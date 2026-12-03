// Text out of a CV, as in Side'ish: PDF and Word through officeparser, old binary Word through word-extractor, plain
// text as it is.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { checkCvFileName, MAX_CV_BYTES, MAX_CV_TEXT_CHARS } from '@job-crawler/contracts';
import { parseOffice } from 'officeparser';
import WordExtractor from 'word-extractor';

/** A problem with this CV the person can act on: the message is shown to them, and trying again won't help. */
export class CvError extends Error {
  override readonly name = 'CvError';
}

export function tidy(text: string | null | undefined): string {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** → the document's text; throws CvError with a message fit to show. */
export async function extractText(name: string, data: Buffer): Promise<string> {
  const problem = checkCvFileName(name);
  if (problem) throw new CvError(problem);
  if (data.byteLength > MAX_CV_BYTES) throw new CvError('Too large (the limit is 10 MB)');
  const ext = extname(name).toLowerCase();
  let text: string;
  if (ext === '.txt') {
    text = data.toString('utf8');
  } else {
    // Both readers want a file: a private temp folder, removed afterwards.
    const dir = await mkdtemp(join(tmpdir(), 'jobcrawler-cv-'));
    const file = join(dir, `document${ext}`);
    try {
      await writeFile(file, data);
      if (ext === '.doc') {
        text = (await new WordExtractor().extract(file)).getBody();
      } else {
        const ast = await parseOffice(file, { ocr: false, extractAttachments: false, includeRawContent: false });
        text = (await ast.to('text')).value;
      }
    } catch (err) {
      throw new CvError("Couldn't read the file. Save it again as a PDF or paste the text instead.", { cause: err });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  text = tidy(text);
  if (!text) {
    throw new CvError(
      ext === '.pdf'
        ? 'No text found. It may be a scanned PDF (an image of text). Paste the text instead.'
        : 'No text found',
    );
  }
  if (text.length > MAX_CV_TEXT_CHARS) throw new CvError('This is too long to be a CV. Use a shorter document.');
  return text;
}
