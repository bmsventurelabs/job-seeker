import type { CoreField, ProfileData } from '@job-crawler/contracts';

const empty = (value: string | null) => !value?.trim();

/** The core fields a profile still lacks: what the side panel flags as "needs you". */
export function missingFields(data: ProfileData): CoreField[] {
  const { basics, preferences } = data;
  const checks: [CoreField, boolean][] = [
    ['basics.fullName', empty(basics.fullName)],
    ['basics.email', empty(basics.email)],
    ['basics.phone', empty(basics.phone)],
    ['basics.location', empty(basics.location)],
    ['roles', data.roles.length === 0],
    ['skills', data.skills.length === 0],
    ['experience', data.experience.length === 0],
    ['education', data.education.length === 0],
    ['preferences.expectedSalary', empty(preferences.expectedSalary)],
    ['preferences.noticePeriod', empty(preferences.noticePeriod)],
    ['preferences.allowedToWorkIn', preferences.allowedToWorkIn.length === 0],
  ];
  return checks.filter(([, isMissing]) => isMissing).map(([field]) => field);
}

/**
 * The text embedded for matching: what the person does, not who they are. Name and contact details leave the
 * country only when they have to, and they say nothing about which jobs fit. Empty when there is nothing to match on.
 */
export function profileText(data: ProfileData): string {
  const lines = [
    data.roles.length ? `Target roles: ${data.roles.join(', ')}` : '',
    data.skills.length ? `Skills: ${data.skills.join(', ')}` : '',
    data.basics.summary ?? '',
    ...data.experience.map((job) =>
      [[job.title, job.company].filter(Boolean).join(' at '), job.description].filter(Boolean).join(': '),
    ),
    ...data.education.map((entry) => [entry.qualification, entry.institution].filter(Boolean).join(', ')),
  ];
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}
