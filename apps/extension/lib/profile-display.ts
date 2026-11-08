// How a profile reads on the profile screens. Kept apart from the screens so it can be tested on its own.
import {
  CORE_FIELDS,
  type CoreField,
  checkCvFileName,
  MAX_CV_BYTES,
  type Profile,
  type ProfileData,
} from '@job-seeker/contracts';

/** The file name the api gives pasted text. */
const PASTED = 'pasted.txt';

/** True while the worker has the CV (the api times a stuck parse out after an hour; the list just says so). */
export const isReading = (profile: Pick<Profile, 'parseStatus'>) =>
  profile.parseStatus === 'pending' || profile.parseStatus === 'parsing';

/** Share of the key fields filled, as a whole percentage. */
export function completeness(profile: Pick<Profile, 'missing'>): number {
  return Math.round(((CORE_FIELDS.length - profile.missing.length) / CORE_FIELDS.length) * 100);
}

/** Where the profile came from: "From cv.pdf", "From pasted text", or nothing for one made by hand. */
export function cvSource(cvFileName: string | null): string | null {
  if (!cvFileName) return null;
  return cvFileName === PASTED ? 'From pasted text' : `From ${cvFileName}`;
}

export const needCount = (n: number) => `${n} ${n === 1 ? 'field needs' : 'fields need'} you`;

/** The banner at the top of the editor. */
export function filledLine(profile: Pick<Profile, 'missing' | 'cvFileName'>): { filled: number; from: string } {
  return {
    filled: CORE_FIELDS.length - profile.missing.length,
    from: profile.cvFileName === PASTED ? 'your pasted CV' : (profile.cvFileName ?? ''),
  };
}

/** Why this file can't be uploaded, or null when it can. */
export function checkCvFile(file: { name: string; size: number }): string | null {
  const problem = checkCvFileName(file.name);
  if (problem) return problem;
  if (file.size === 0) return 'This file is empty';
  if (file.size > MAX_CV_BYTES) return 'Too large (the limit is 10 MB)';
  return null;
}

export const NOTICE_PERIODS = ['Immediately', '2 weeks', '1 month'];

/** "South Africa, Botswana" → ["South Africa", "Botswana"]. */
export const splitList = (text: string) =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

const clean = (value: string | null) => {
  const trimmed = value?.trim() ?? '';
  return trimmed ? trimmed : null;
};
const cleanList = (values: string[]) => values.map((v) => v.trim()).filter(Boolean);
const isBlank = (entry: Record<string, string | null>) => Object.values(entry).every((v) => !v?.trim());

/** What gets saved: blanks are null ("not known"), and entries left completely empty are dropped. */
export function cleanProfileData(data: ProfileData): ProfileData {
  const cleanEntry = <T extends Record<string, string | null>>(entry: T): T =>
    Object.fromEntries(Object.entries(entry).map(([k, v]) => [k, clean(v)])) as T;
  return {
    basics: cleanEntry(data.basics),
    roles: cleanList(data.roles),
    skills: cleanList(data.skills),
    experience: data.experience.filter((e) => !isBlank(e)).map(cleanEntry),
    education: data.education.filter((e) => !isBlank(e)).map(cleanEntry),
    preferences: {
      expectedSalary: clean(data.preferences.expectedSalary),
      noticePeriod: clean(data.preferences.noticePeriod),
      allowedToWorkIn: cleanList(data.preferences.allowedToWorkIn),
    },
  };
}

/** A field's value, to tell whether the person has changed it since it was flagged. */
export function fieldValue(data: ProfileData, field: CoreField): unknown {
  const [group, key] = field.split('.') as [keyof ProfileData, string | undefined];
  const value = data[group];
  return key ? (value as Record<string, unknown>)[key] : value;
}

/** "2019 – now", "2015 – 2019", or nothing. */
export function dateRange(start: string | null, end: string | null): string | null {
  if (!start && !end) return null;
  return `${start || '?'} – ${end || (start ? 'now' : '?')}`;
}
