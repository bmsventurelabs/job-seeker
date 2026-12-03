// The one page the browser sees during sign-in: plain HTML, no scripts, inline styles only.

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function problemPage(title: string, message: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)} · Job Crawler</title>
<style>body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1a1a1a;background:#fafafa;max-width:420px;margin:15vh auto;padding:0 16px;text-align:center}
h1{font-size:20px}p{color:#555;line-height:1.5}</style>
</head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`;
}
