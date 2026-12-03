// The cv-parser agent and the parse-cv workflow: extract text → cv-parser → flag missing fields → embed the profile.
import { CORE_FIELDS, CoreField, ParsedCv } from '@job-crawler/contracts';
import { missingFields } from '@job-crawler/core';
import { DAILY_AI_CALLS, type Db, schema, takeAiCall } from '@job-crawler/db';
import { CV_PARSER_INSTRUCTIONS, cvParserPrompt, PRIVATE_ROUTING } from '@job-crawler/llm';
import type { Storage } from '@job-crawler/storage';
import { Agent } from '@mastra/core/agent';
import type { MastraModelConfig } from '@mastra/core/llm';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { CvError, extractText } from '../cv/extract';

export { DAILY_AI_CALLS };

/** Room for a long CV as JSON. */
const MAX_OUTPUT_TOKENS = 8_000;

export const createCvParser = (model: MastraModelConfig) =>
  new Agent({ id: 'cv-parser', name: 'cv-parser', instructions: CV_PARSER_INSTRUCTIONS, model });

// What the agent itself returns: ParsedCv with an empty string for "not known". Claude's structured output allows at
// most 16 nullable fields in a schema, and a profile has more, so null is put back afterwards.
const text = z.string();
export const CvParserOutput = z.object({
  profile: z.object({
    basics: z.object({
      fullName: text,
      email: text,
      phone: text,
      location: text,
      linkedinUrl: text,
      websiteUrl: text,
      summary: text,
    }),
    roles: z.array(text),
    skills: z.array(text),
    experience: z.array(
      z.object({ title: text, company: text, location: text, startDate: text, endDate: text, description: text }),
    ),
    education: z.array(z.object({ institution: text, qualification: text, startDate: text, endDate: text })),
    preferences: z.object({ expectedSalary: text, noticePeriod: text, allowedToWorkIn: z.array(text) }),
  }),
  missing: z.array(CoreField),
});

/** Blank fields become null, blank list items go, and everything else is trimmed. */
function blanksToNull(value: unknown): unknown {
  if (typeof value === 'string') return value.trim() || null;
  if (Array.isArray(value)) return value.map(blanksToNull).filter((item) => item !== null);
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, blanksToNull(item)]));
  return value;
}

/** One call to the agent. */
export async function parseCvText(agent: Agent<'cv-parser'>, cvText: string): Promise<ParsedCv> {
  const result = await agent.generate(cvParserPrompt(cvText), {
    ...PRIVATE_ROUTING,
    structuredOutput: { schema: CvParserOutput },
    modelSettings: { maxOutputTokens: MAX_OUTPUT_TOKENS },
  });
  return ParsedCv.parse(blanksToNull(result.object));
}

/** What the agent left out, and what it flagged as unsure, in one order. */
export function flagMissing({ profile, missing }: ParsedCv): CoreField[] {
  const flagged = new Set<CoreField>([...missingFields(profile), ...missing]);
  return CORE_FIELDS.filter((field) => flagged.has(field));
}

export interface ParseCvDeps {
  db: Db;
  storage: Storage;
  agent: Agent<'cv-parser'>;
  /** Embeds a saved profile. A failure here must not lose the parse. */
  embed(profileId: string): Promise<void>;
  dailyAiCalls?: number;
}

const Input = z.object({ profileId: z.uuid() });
const Extracted = Input.extend({ text: z.string() });
const Parsed = Input.extend({ parsed: ParsedCv });

export function createParseCv({ db, storage, agent, embed, dailyAiCalls = DAILY_AI_CALLS }: ParseCvDeps) {
  const { profiles } = schema;

  const extract = createStep({
    id: 'extract-text',
    inputSchema: Input,
    outputSchema: Extracted,
    execute: async ({ inputData: { profileId } }) => {
      const [row] = await db
        .select({ path: profiles.cvFilePath, fileName: profiles.cvFileName })
        .from(profiles)
        .where(eq(profiles.id, profileId));
      if (!row?.path || !row.fileName) throw new CvError('There is no CV on this profile');
      const file = await storage.get(row.path);
      if (!file) throw new CvError('The upload did not arrive. Please upload it again.');
      return { profileId, text: await extractText(row.fileName, file) };
    },
  });

  const parse = createStep({
    id: 'cv-parser',
    inputSchema: Extracted,
    outputSchema: Parsed,
    execute: async ({ inputData: { profileId, text } }) => {
      const [row] = await db.select({ userId: profiles.userId }).from(profiles).where(eq(profiles.id, profileId));
      if (!row) throw new CvError('This profile no longer exists');
      if (!(await takeAiCall(db, row.userId, dailyAiCalls)))
        throw new CvError("You've reached today's limit. Please try again tomorrow.");
      return { profileId, parsed: await parseCvText(agent, text) };
    },
  });

  const flag = createStep({
    id: 'flag-missing',
    inputSchema: Parsed,
    outputSchema: Input,
    execute: async ({ inputData: { profileId, parsed } }) => {
      await db
        .update(profiles)
        .set({ data: parsed.profile, missing: flagMissing(parsed), parseStatus: 'ready', parseError: null })
        .where(eq(profiles.id, profileId));
      return { profileId };
    },
  });

  const embedStep = createStep({
    id: 'embed-profile',
    inputSchema: Input,
    outputSchema: Input,
    execute: async ({ inputData: { profileId } }) => {
      await embed(profileId);
      return { profileId };
    },
  });

  return createWorkflow({
    id: 'parse-cv',
    inputSchema: Input,
    outputSchema: Input,
    // The steps pass the CV's text and the profile between them, and a stored run would keep them in Mastra's tables,
    // out of reach of "delete my data". So this workflow's runs aren't stored.
    options: { shouldPersistSnapshot: () => false },
  })
    .then(extract)
    .then(parse)
    .then(flag)
    .then(embedStep)
    .commit();
}
