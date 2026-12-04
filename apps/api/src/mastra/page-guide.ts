// The page guide: what one page of an application flow is, its way on, and which fields take profile values, read by
// Claude (Haiku) from an outline the extension made without the person in it. Pages repeat (every applicant sees the
// same sign-in page), so a reading is kept for a month by the outline it was made from, and a page read before costs
// nothing.
import { createHash } from 'node:crypto';
import { fitGuide, GuideField, PAGE_KINDS, type PageGuide, type PageOutline } from '@job-crawler/contracts';
import { DAILY_AI_CALLS, type Db, schema, takeAiCall } from '@job-crawler/db';
import { PAGE_GUIDE_INSTRUCTIONS, pageGuidePrompt, PRIVATE_ROUTING } from '@job-crawler/llm';
import { Agent } from '@mastra/core/agent';
import type { MastraModelConfig } from '@mastra/core/llm';
import { and, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';

const { pageGuides } = schema;

/** Room for its thinking and one entry per field. */
const MAX_OUTPUT_TOKENS = 5_000;
const KEEP_DAYS = 30;
const PROFILE_KEYS = new Set<string>(GuideField.shape.key.unwrap().options);

export const createPageGuide = (model: MastraModelConfig) =>
  new Agent({ id: 'page-guide', name: 'page-guide', instructions: PAGE_GUIDE_INSTRUCTIONS, model });

// Empty strings for none: Claude's structured output allows few nullable fields.
export const PageGuideOutput = z.object({
  kind: z.enum(PAGE_KINDS),
  message: z.string(),
  nextRef: z.string(),
  fields: z.array(z.object({ id: z.string(), use: z.enum(['profile', 'question', 'left']), key: z.string() })),
});

/**
 * What a reading is kept by: the outline without what changes between visits (which fields hold values, and the ids
 * and numbers in the address).
 */
export function guideKey(outline: PageOutline): string {
  const url = outline.url
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\d+/g, ':n');
  const page = { ...outline, url, fields: outline.fields.map(({ filled: _, ...field }) => field) };
  return createHash('sha256').update(JSON.stringify(page)).digest('base64url');
}

export type GuideResult = { ok: true; guide: PageGuide } | { ok: false; reason: 'capped' };

export function pageGuider({
  db,
  agent,
  dailyAiCalls = DAILY_AI_CALLS,
}: {
  db: Db;
  agent: Agent<'page-guide'>;
  dailyAiCalls?: number;
}) {
  return async ({ userId, outline }: { userId: string; outline: PageOutline }): Promise<GuideResult> => {
    const key = guideKey(outline);
    const [kept] = await db
      .select({ guide: pageGuides.guide })
      .from(pageGuides)
      .where(and(eq(pageGuides.key, key), gt(pageGuides.createdAt, sql`now() - make_interval(days => ${KEEP_DAYS})`)));
    if (kept) return { ok: true, guide: fitGuide(kept.guide, outline) };
    if (!(await takeAiCall(db, userId, dailyAiCalls))) return { ok: false, reason: 'capped' };

    const result = await agent.generate(pageGuidePrompt(outline), {
      ...PRIVATE_ROUTING,
      structuredOutput: { schema: PageGuideOutput },
      modelSettings: { maxOutputTokens: MAX_OUTPUT_TOKENS },
    });
    const out = PageGuideOutput.parse(result.object);
    // Checked against the page: a way on that is one of its own actions and safe to press, and its own fields.
    const guide = fitGuide(
      {
        kind: out.kind,
        message: out.message.slice(0, 300),
        next: out.nextRef ? { ref: out.nextRef, label: '', opensHost: null } : null,
        fields: out.fields.map((field) => ({
          id: field.id,
          use: field.use,
          key: PROFILE_KEYS.has(field.key) ? (field.key as GuideField['key']) : null,
        })),
      },
      outline,
    );
    await db
      .insert(pageGuides)
      .values({ key, guide })
      .onConflictDoUpdate({ target: pageGuides.key, set: { guide, createdAt: sql`now()` } });
    return { ok: true, guide };
  };
}

export type PageGuider = ReturnType<typeof pageGuider>;
