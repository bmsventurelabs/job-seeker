// The extension's side of the page guide: what leaves the browser, and what to do when the api can't say.
import { type PageGuide, type PageKind, type PageOutline, safeNext } from '@job-crawler/contracts';

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
/** Phone numbers: 9 or more digits, with the spaces, dashes and brackets people write them with. */
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The outline without the person in it: their name, email and phone, which a signed-in page shows in its menus and
 * greetings, and any other email address or phone number.
 */
export function scrubOutline(outline: PageOutline, own: (string | null | undefined)[]): PageOutline {
  const words = own
    .flatMap((value) => (value ? [value, ...value.split(/\s+/)] : []))
    .map((value) => value.trim())
    .filter((value) => value.length >= 3);
  const mine = words.length
    ? new RegExp(
        `\\b(${words
          .sort((a, b) => b.length - a.length)
          .map(escape)
          .join('|')})\\b`,
        'gi',
      )
    : null;
  const clean = (value: string) => {
    const out = value.replace(EMAIL, '[email]').replace(PHONE, '[phone]');
    return mine ? out.replace(mine, '[you]') : out;
  };
  return {
    ...outline,
    title: clean(outline.title),
    headings: outline.headings.map(clean),
    dialogs: outline.dialogs.map(clean),
    fields: outline.fields.map((field) => ({ ...field, label: clean(field.label), options: field.options.map(clean) })),
    actions: outline.actions.map((action) => ({ ...action, label: clean(action.label) || action.label })),
  };
}

const ONWARD = /\b(apply|continue|next|proceed|go to (the )?(job|application)|take me to the job|no,? thanks)\b/i;

const MESSAGES: Record<PageKind, string> = {
  application: 'Job Crawler filled what it could. Review the form, then continue on the page.',
  job_ad: 'This is the job ad. Open the application to carry on.',
  sign_in: 'This site wants you to sign in. Sign in on the page, then Job Crawler carries on.',
  create_account: 'This site wants an account. Create it on the page yourself, then Job Crawler carries on.',
  gate: 'Something is in the way of the application. Deal with it on the page, then scan again.',
  profile: 'This site wants its own profile filled in before you apply.',
  assessment: 'This step is a test or interview, which is yours to do.',
  review: 'Check your application, then submit it on the page yourself.',
  done: 'It looks like your application is in. Add it to your tracker.',
  other: 'Open the application form, then scan again.',
};

/** A guide from the page's own signs, for when the api can't give one (offline, or today's AI use is up). */
export function localGuide(outline: PageOutline): PageGuide {
  const kind: PageKind = outline.hasCaptcha
    ? 'gate'
    : outline.hasPassword
      ? outline.fields.length > 2 || /sign ?up|register|create/i.test(outline.headings.join(' '))
        ? 'create_account'
        : 'sign_in'
      : outline.hasMedia
        ? 'assessment'
        : outline.fields.length >= 3
          ? 'application'
          : outline.actions.some((action) => /\bapply\b/i.test(action.label))
            ? 'job_ad'
            : 'other';
  const onward =
    kind === 'sign_in' || kind === 'create_account' || kind === 'assessment'
      ? undefined
      : // A dialog's way on first: it is in front of everything else.
        [...outline.actions]
          .sort((a, b) => Number(b.inDialog) - Number(a.inDialog))
          .find((action) => ONWARD.test(action.label) && safeNext(action.label));
  return {
    kind,
    message: MESSAGES[kind],
    next: onward ? { ref: onward.ref, label: onward.label, opensHost: onward.opensHost } : null,
    fields: outline.fields.map((field) => ({
      id: field.id,
      use: kind === 'application' ? 'question' : 'left',
      key: null,
    })),
  };
}
