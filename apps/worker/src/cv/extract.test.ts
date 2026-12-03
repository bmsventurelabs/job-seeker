// Tiny real files, built here, as in Side'ish's extract test.
import { MAX_CV_BYTES, MAX_CV_TEXT_CHARS } from '@job-crawler/contracts';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { extractText, tidy } from './extract';

function docx(paragraphs: string[]) {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/document.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    ),
  });
}

/** A one-page PDF with real text (offsets computed so the file is valid). */
function pdf(lines: string[]) {
  const content = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) '`).join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

const buf = (data: string | Uint8Array) => Buffer.from(data);

describe('extractText', () => {
  it.each([
    ['cv.txt', buf('Ada Lovelace\n\nAnalytical engines.'), 'Analytical'],
    ['cv.docx', buf(docx(['Ada Lovelace, engineer.', 'Cut failures from 4% to 0.3%.'])), '0.3%'],
    ['CV.PDF', buf(pdf(['Ada Lovelace', 'Senior Engineer at Analytical Co'])), 'Analytical Co'],
  ])(
    '%s',
    async (name, data, expected) => {
      expect(await extractText(name, data)).toContain(expected);
    },
    30_000,
  ); // the first PDF loads the parser: ~5 s on a busy machine

  it('refuses what it cannot read, with what to do instead', async () => {
    await expect(extractText('photo.png', buf('x'))).rejects.toThrow(/Use a/);
    await expect(extractText('empty.txt', buf('   '))).rejects.toThrow(/No text/);
    await expect(extractText('broken.pdf', buf('not a pdf'))).rejects.toThrow(/Couldn't read/);
    await expect(extractText('huge.txt', Buffer.alloc(MAX_CV_BYTES + 1, 97))).rejects.toThrow(/limit is 10 MB/);
    await expect(extractText('long.txt', Buffer.alloc(MAX_CV_TEXT_CHARS + 1, 97))).rejects.toThrow(/too long/);
  });

  it('tidies what extraction leaves behind', () => {
    expect(tidy('a  b\r\n\n\n\nc \n d')).toBe('a b\n\nc\nd');
  });
});
