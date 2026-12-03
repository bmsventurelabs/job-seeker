// Field matching for autofill: which profile value a form field asks for, how a saved answer is found again, and which
// option of a choice an answer means. Used by the extension's adapters and the api's autofill workflow.
import type { ProfileData } from '@job-crawler/contracts';

/** What a form can ask for that the profile holds. */
export const PROFILE_KEYS = [
  'firstName',
  'lastName',
  'fullName',
  'email',
  'phone',
  'location',
  'linkedin',
  'website',
  'currentCompany',
  'currentTitle',
] as const;
export type ProfileKey = (typeof PROFILE_KEYS)[number];

const blank = (value: string | null | undefined) => !value?.trim();

/** The job the person is in now: the most recent one with no end date. */
function currentJob(data: ProfileData) {
  return data.experience.find((job) => !blank(job.startDate) && blank(job.endDate)) ?? null;
}

/** The profile's value for a key, or null when the profile doesn't have it. */
export function profileValue(key: ProfileKey, data: ProfileData): string | null {
  const { basics } = data;
  const words = basics.fullName?.trim().split(/\s+/) ?? [];
  const value = (() => {
    switch (key) {
      case 'firstName':
        return words.length > 1 ? words[0] : null;
      case 'lastName':
        return words.length > 1 ? words.slice(1).join(' ') : null;
      case 'fullName':
        return basics.fullName;
      case 'email':
        return basics.email;
      case 'phone':
        return basics.phone;
      case 'location':
        return basics.location;
      case 'linkedin':
        return basics.linkedinUrl;
      case 'website':
        return basics.websiteUrl;
      case 'currentCompany':
        return currentJob(data)?.company ?? null;
      case 'currentTitle':
        return currentJob(data)?.title ?? null;
    }
  })();
  return blank(value) ? null : value!.trim();
}

/** A label as a question, without the marks forms add to it: "Email *" → "Email". */
export function cleanLabel(label: string): string {
  return label
    .replace(/[*✱]/g, ' ')
    .replace(/\((required|optional)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** How a saved answer is found again: the same question, whatever its case, punctuation or required mark. */
export function questionKey(label: string): string {
  return cleanLabel(label)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Whole labels only: "What's the name you'd prefer us to use?" is a question, not the name field.
const LABELS: [ProfileKey, RegExp][] = [
  ['firstName', /^(first|given|legal first) name$/],
  ['lastName', /^(last|family|legal last) name$|^surname$/],
  ['fullName', /^(full |legal |your )?name$/],
  ['email', /^(your )?e ?mail( address)?$/],
  ['phone', /^(phone|mobile|cell|telephone|contact)( phone)?( number)?$/],
  ['location', /^(current )?(location|city)$|^where are you (currently )?(based|located)$/],
  ['linkedin', /^linkedin( profile)?( url| link)?$/],
  ['website', /^(personal )?(website|portfolio)( url| link)?$|^other website$/],
  ['currentCompany', /^current (company|employer)$/],
  ['currentTitle', /^current (job )?title$/],
];

/** The profile value a field asks for, from its label alone, or null when it is a question for the person. */
export function keyFromLabel(label: string): ProfileKey | null {
  const key = questionKey(label);
  return LABELS.find(([, pattern]) => pattern.test(key))?.[0] ?? null;
}

// Equal-opportunity and demographic questions are the person's to answer or not: the AI never answers them.
const DEMOGRAPHIC =
  /\b(gender|sex|race|racial|ethnicity|ethnic|hispanic|latin[oax]|veteran|disability|disabled|sexual orientation|transgender|pronouns?)\b/;

export const isDemographic = (label: string) => DEMOGRAPHIC.test(questionKey(label));

const YES_NO = /^(yes|no)\b/;

/**
 * The option an answer means, or null when it means none of them. Exact first, then the option that starts with the
 * answer ("No" → "No, I do not"), then yes or no by their first word.
 */
export function matchOption(options: string[], answer: string): string | null {
  const wanted = questionKey(answer);
  if (!wanted) return null;
  const keyed = options.map((option) => ({ option, key: questionKey(option) })).filter(({ key }) => key);
  const exact = keyed.find(({ key }) => key === wanted);
  if (exact) return exact.option;
  const starts = keyed.filter(({ key }) => key.startsWith(`${wanted} `));
  if (starts.length === 1) return starts[0]!.option;
  const yesNo = YES_NO.exec(wanted)?.[1];
  if (yesNo) {
    const same = keyed.filter(({ key }) => YES_NO.exec(key)?.[1] === yesNo);
    if (same.length === 1) return same[0]!.option;
  }
  return null;
}

/**
 * What the form-filler agent is told about the person. No name or contact details: the adapter fills those on the page,
 * and they needn't leave the country for an answer.
 */
export function formProfileText(data: ProfileData): string {
  const { basics, preferences } = data;
  const dates = (start: string | null, end: string | null) =>
    start ? `${start} to ${blank(end) ? 'now' : end}` : (end ?? '');
  const lines = [
    basics.location ? `Location: ${basics.location}` : '',
    data.roles.length ? `Target roles: ${data.roles.join(', ')}` : '',
    data.skills.length ? `Skills: ${data.skills.join(', ')}` : '',
    basics.summary ? `Summary: ${basics.summary}` : '',
    preferences.expectedSalary ? `Expected salary: ${preferences.expectedSalary}` : '',
    preferences.noticePeriod ? `Notice period: ${preferences.noticePeriod}` : '',
    preferences.allowedToWorkIn.length ? `Allowed to work in: ${preferences.allowedToWorkIn.join(', ')}` : '',
    data.experience.length ? 'Experience, most recent first:' : '',
    ...data.experience.map((job) =>
      [
        `- ${[job.title, job.company].filter(Boolean).join(' at ')}`,
        [job.location, dates(job.startDate, job.endDate)].filter(Boolean).join(', '),
        job.description ?? '',
      ]
        .filter(Boolean)
        .join('. '),
    ),
    data.education.length ? 'Education:' : '',
    ...data.education.map(
      (entry) =>
        `- ${[entry.qualification, entry.institution, dates(entry.startDate, entry.endDate)].filter(Boolean).join(', ')}`,
    ),
  ];
  return lines.filter(Boolean).join('\n');
}
