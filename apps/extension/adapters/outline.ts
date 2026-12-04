// An outline of a page no adapter knows, for the page guide: its fields (as the generic adapter reads them), the
// buttons and links the person could press, headings, any open dialog, and a few flags. Labels only: never what is
// typed into a field. Each action gets a mark, so the panel can press the one the guide picked.
import {
  MAX_OUTLINE_ACTIONS,
  MAX_OUTLINE_FIELDS,
  type OutlineAction,
  type PageOutline,
  safeNext,
} from '@job-crawler/contracts';
import { shown, text } from './dom';
import { scanControls } from './generic';

const DIALOGS = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
const ACTIONS = 'button, a[href], [role="button"], [role="link"], input[type="submit"], input[type="button"]';
const CAPTCHA =
  'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .cf-turnstile, .g-recaptcha, .h-captcha';
const MEDIA = /\b(camera|microphone|webcam|video interview|record (a |your )?(video|answer))\b/i;
/** Site furniture: pressed last, if at all. */
const CHROME = 'nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"]';

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** Open dialogs and pop-ups the person sees. */
export const openDialogs = () => [...document.querySelectorAll(DIALOGS)].filter(shown);

function actionLabel(el: Element): string {
  const label =
    el instanceof HTMLInputElement
      ? el.value
      : text(el) || el.getAttribute('aria-label') || el.getAttribute('title') || '';
  return clip(label.replace(/\s+/g, ' ').trim(), 100);
}

let marked = 0;

/** The action's mark, put on it the first time it is seen. */
function refFor(el: HTMLElement): string {
  if (!el.dataset.jobcrawlerAction) el.dataset.jobcrawlerAction = String((++marked % 9999) + 1);
  return `a${el.dataset.jobcrawlerAction}`;
}

/** Where a link goes, when it leaves this site. */
export function linkHost(el: Element): string | null {
  if (!(el instanceof HTMLAnchorElement)) return null;
  try {
    const url = new URL(el.href, location.href);
    return /^https?:$/.test(url.protocol) && url.host !== location.host ? url.host : null;
  } catch {
    return null;
  }
}

function actions(dialogs: Element[]): OutlineAction[] {
  const found = [...document.querySelectorAll<HTMLElement>(ACTIONS)].filter(
    (el) => shown(el) && !(el as HTMLButtonElement).disabled && !el.parentElement?.closest(ACTIONS),
  );
  const inDialog = (el: Element) => dialogs.some((dialog) => dialog.contains(el));
  // A dialog's choices first, then the page's own, then its menus and footer.
  const rank = (el: Element) => (inDialog(el) ? 0 : el.closest(CHROME) ? 2 : 1);
  const seen = new Set<string>();
  const out: OutlineAction[] = [];
  for (const el of found.sort((a, b) => rank(a) - rank(b))) {
    const label = actionLabel(el);
    const opensHost = linkHost(el);
    const key = `${label}|${opensHost}`;
    if (!label || seen.has(key)) continue;
    seen.add(key);
    out.push({ ref: refFor(el), label, opensHost, inDialog: inDialog(el) });
    if (out.length >= MAX_OUTLINE_ACTIONS) break;
  }
  return out;
}

export function buildOutline(): PageOutline {
  const dialogs = openDialogs();
  const visible = (selector: string) => [...document.querySelectorAll(selector)].filter(shown);
  return {
    url: clip(location.origin + location.pathname, 500),
    title: clip(document.title.trim(), 300),
    headings: visible('h1, h2, h3')
      .map((el) => clip(text(el), 300))
      .filter(Boolean)
      .slice(0, 15),
    dialogs: dialogs
      .map((el) => clip(text(el), 600))
      .filter(Boolean)
      .slice(0, 3),
    hasPassword: visible('input[type="password"]').length > 0,
    hasCaptcha: !!document.querySelector(CAPTCHA),
    hasMedia: visible('video').length > 0 || MEDIA.test((document.body.innerText ?? '').slice(0, 20_000)),
    fields: scanControls(document.body)
      .slice(0, MAX_OUTLINE_FIELDS)
      .map((field) => ({
        id: field.id,
        label: clip(field.label, 300),
        kind: field.kind,
        required: field.required,
        options: field.options.slice(0, 20).map((option) => clip(option, 100)),
        filled: field.plan === 'done',
      })),
    actions: actions(dialogs),
  };
}

/**
 * Presses the action the person chose in the panel, if it is still on the page and safe to press. A link that opens a
 * new tab isn't clicked: Chrome would block it as a pop-up, so its address goes back for the extension to open.
 */
export function act(ref: string): { done: boolean; open: string | null } {
  const el = /^a\d{1,4}$/.test(ref)
    ? document.querySelector<HTMLElement>(`[data-jobcrawler-action="${ref.slice(1)}"]`)
    : null;
  if (!el || !shown(el) || !safeNext(actionLabel(el))) return { done: false, open: null };
  if (el instanceof HTMLAnchorElement && el.target && el.target !== '_self') {
    try {
      const url = new URL(el.href, location.href);
      if (/^https?:$/.test(url.protocol)) return { done: true, open: url.href };
    } catch {
      return { done: false, open: null };
    }
  }
  el.click();
  return { done: true, open: null };
}
