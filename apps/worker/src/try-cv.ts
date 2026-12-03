// Tries the real parser on a CV, for the plan's Phase 1 test ("5 real CVs parse with every core field right"), while
// there are no screens yet. Needs only OPENROUTER_API_KEY: no database, no bucket, and nothing is stored. Prints personal
// details to the terminal. Not part of the build.
//   pnpm --filter @job-crawler/worker try-cv /path/to/cv.pdf
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { mastraModel } from '@job-crawler/llm';
import { Mastra } from '@mastra/core/mastra';
import { CvError, extractText } from './cv/extract';
import { createCvParser, flagMissing, parseCvText } from './mastra/parse-cv';

const [file] = process.argv.slice(2);
const apiKey = process.env.OPENROUTER_API_KEY;
if (!file) throw new Error('Usage: try-cv <file>');
if (!apiKey) throw new Error('Set OPENROUTER_API_KEY (apps/worker/.env)');

const path = resolve(process.env.INIT_CWD ?? process.cwd(), file);
try {
  const text = await extractText(basename(path), await readFile(path));
  const cvParser = createCvParser({ id: mastraModel('haiku'), apiKey });
  // Registered so that it doesn't log failures, CV included, to the console.
  new Mastra({ agents: { cvParser }, logger: false });
  const parsed = await parseCvText(cvParser, text);
  console.log(JSON.stringify({ profile: parsed.profile, needsYou: flagMissing(parsed) }, null, 2));
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
    console.error(`No file at ${path}`);
    process.exit(1);
  }
  const status = (err as { statusCode?: unknown }).statusCode;
  console.error(
    err instanceof CvError ? err.message : `${(err as Error).name}${status ? ` (HTTP ${String(status)})` : ''}`,
  );
  process.exit(1);
}
