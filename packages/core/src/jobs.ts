// The pure rules of job ingestion and ranking.
import type { ExperienceEntry, JobSource, JobTier, NewJob, ProfileData } from '@job-crawler/contracts';
import { profileText } from './profile';

// --- Text ---

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  bull: '•',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Plain text from a job ad's HTML. Greenhouse escapes its HTML once more, so entities are decoded before the tags go. */
export function htmlToText(html: string): string {
  return decodeEntities(
    decodeEntities(html)
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<\/?(p|div|br|li|ul|ol|h[1-6]|tr|section)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** The most of a job ad that is embedded or scored: longer ones repeat boilerplate, and this bounds what a call costs. */
export const MAX_JOB_TEXT_CHARS = 8_000;

/** The text embedded for matching, and scored. */
export function jobText(job: Pick<NewJob, 'title' | 'company' | 'location' | 'remote' | 'description'>): string {
  const place = [job.location, job.remote ? 'Remote' : ''].filter(Boolean).join(' · ');
  return [job.title, job.company, place, job.description.slice(0, MAX_JOB_TEXT_CHARS)].filter(Boolean).join('\n');
}

// --- De-duplication ---

const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Company + title + location, so the same job from two sources has one key. */
export function dedupeKey(job: Pick<NewJob, 'company' | 'title' | 'location'>): string {
  return [job.company, job.title, job.location].map(normalise).join('|');
}

/** Whose copy of a job to keep: boards link to the real form and give the whole ad; Adzuna gives only a snippet. */
const SOURCE_ORDER: JobSource[] = ['greenhouse', 'lever', 'ashby', 'jsearch', 'adzuna', 'page'];

/** Keeps one job per key, preferring the better source. */
export function dedupeJobs<T extends NewJob>(jobs: T[]): T[] {
  const kept = new Map<string, T>();
  for (const job of jobs) {
    const key = dedupeKey(job);
    const held = kept.get(key);
    if (!held || SOURCE_ORDER.indexOf(job.source) < SOURCE_ORDER.indexOf(held.source)) kept.set(key, job);
  }
  return [...kept.values()];
}

// --- Location and work authorisation ---

type Region = 'africa' | 'emea' | 'europe' | 'americas' | 'apac';

// Every country, so that a job abroad is never mistaken for one that names no place. The regions are what a "Remote -
// EMEA" job might mean by it.
const COUNTRIES_BY_REGION: [Region[], string[]][] = [
  [
    ['africa', 'emea'],
    // prettier-ignore
    ['South Africa', 'Algeria', 'Angola', 'Benin', 'Botswana', 'Burkina Faso', 'Burundi', 'Cameroon', 'Cape Verde', 'Central African Republic', 'Chad', 'Comoros', 'Congo', 'Djibouti', 'Egypt', 'Equatorial Guinea', 'Eritrea', 'Eswatini', 'Ethiopia', 'Gabon', 'Gambia', 'Ghana', 'Guinea', 'Ivory Coast', 'Kenya', 'Lesotho', 'Liberia', 'Libya', 'Madagascar', 'Malawi', 'Mali', 'Mauritania', 'Mauritius', 'Morocco', 'Mozambique', 'Namibia', 'Niger', 'Nigeria', 'Rwanda', 'Senegal', 'Seychelles', 'Sierra Leone', 'Somalia', 'South Sudan', 'Sudan', 'Tanzania', 'Togo', 'Tunisia', 'Uganda', 'Zambia', 'Zimbabwe'],
  ],
  [
    ['europe', 'emea'],
    // prettier-ignore
    ['United Kingdom', 'Albania', 'Andorra', 'Armenia', 'Austria', 'Azerbaijan', 'Belarus', 'Belgium', 'Bosnia', 'Bulgaria', 'Croatia', 'Cyprus', 'Czech Republic', 'Czechia', 'Denmark', 'Estonia', 'Finland', 'France', 'Germany', 'Greece', 'Hungary', 'Iceland', 'Ireland', 'Italy', 'Kosovo', 'Latvia', 'Lithuania', 'Luxembourg', 'Malta', 'Moldova', 'Montenegro', 'Netherlands', 'North Macedonia', 'Norway', 'Poland', 'Portugal', 'Romania', 'Russia', 'Serbia', 'Slovakia', 'Slovenia', 'Spain', 'Sweden', 'Switzerland', 'Turkey', 'Ukraine'],
  ],
  [
    ['emea'],
    // prettier-ignore
    ['Bahrain', 'Iran', 'Iraq', 'Israel', 'Jordan', 'Kuwait', 'Lebanon', 'Oman', 'Palestine', 'Qatar', 'Saudi Arabia', 'Syria', 'United Arab Emirates', 'Yemen'],
  ],
  [
    ['americas'],
    // prettier-ignore
    ['United States', 'Canada', 'Argentina', 'Bolivia', 'Brazil', 'Chile', 'Colombia', 'Costa Rica', 'Cuba', 'Dominican Republic', 'Ecuador', 'El Salvador', 'Guatemala', 'Haiti', 'Honduras', 'Jamaica', 'Mexico', 'Nicaragua', 'Panama', 'Paraguay', 'Peru', 'Puerto Rico', 'Trinidad', 'Uruguay', 'Venezuela'],
  ],
  [
    ['apac'],
    // prettier-ignore
    ['Afghanistan', 'Australia', 'Bangladesh', 'Cambodia', 'China', 'Georgia', 'Hong Kong', 'India', 'Indonesia', 'Japan', 'Kazakhstan', 'Laos', 'Malaysia', 'Mongolia', 'Myanmar', 'Nepal', 'New Zealand', 'Pakistan', 'Philippines', 'Singapore', 'South Korea', 'Korea', 'Sri Lanka', 'Taiwan', 'Thailand', 'Uzbekistan', 'Vietnam'],
  ],
];

// Other ways a place is written. Codes must match in capitals, as "US" in English prose is a word.
const OTHER_WORDS: Record<string, string[]> = {
  // prettier-ignore
  'South Africa': ['johannesburg', 'cape town', 'durban', 'pretoria', 'sandton', 'centurion', 'midrand', 'stellenbosch', 'gqeberha', 'port elizabeth', 'bloemfontein', 'gauteng', 'western cape', 'eastern cape', 'kwazulu', 'limpopo', 'mpumalanga', 'free state', 'north west province', 'northern cape'],
  // prettier-ignore
  'United States': ['usa', 'america', 'new york', 'nyc', 'san francisco', 'sf', 'washington', 'seattle', 'chicago', 'atlanta', 'boston', 'austin', 'denver', 'dallas', 'houston', 'los angeles', 'miami', 'philadelphia', 'portland', 'san diego', 'san jose', 'mountain view', 'palo alto', 'california', 'texas', 'florida', 'colorado', 'illinois', 'massachusetts', 'new jersey', 'virginia'],
  Canada: ['toronto', 'vancouver', 'montreal', 'ottawa', 'calgary', 'ontario', 'quebec', 'british columbia'],
  'United Kingdom': [
    'england',
    'scotland',
    'wales',
    'northern ireland',
    'london',
    'manchester',
    'edinburgh',
    'britain',
  ],
  Ireland: ['dublin'],
  Germany: ['berlin', 'munich', 'hamburg', 'frankfurt'],
  France: ['paris'],
  Netherlands: ['amsterdam', 'holland'],
  Spain: ['madrid', 'barcelona'],
  Portugal: ['lisbon'],
  Poland: ['warsaw', 'krakow'],
  Sweden: ['stockholm'],
  Switzerland: ['zurich', 'zürich', 'geneva'],
  Israel: ['tel aviv'],
  'United Arab Emirates': ['dubai', 'abu dhabi', 'uae'],
  Kenya: ['nairobi'],
  Nigeria: ['lagos', 'abuja'],
  Egypt: ['cairo'],
  Ghana: ['accra'],
  Brazil: ['são paulo', 'sao paulo'],
  India: ['bangalore', 'bengaluru', 'hyderabad', 'mumbai', 'delhi', 'pune', 'chennai'],
  Australia: ['sydney', 'melbourne'],
  Japan: ['tokyo'],
  'South Korea': ['seoul'],
};
const CODES: Record<string, string[]> = {
  'South Africa': ['ZA', 'RSA', 'SA'],
  'United States': ['US', 'USA', 'NY', 'DC', 'CA', 'WA', 'TX', 'MA', 'IL', 'CO', 'GA', 'FL'],
  Canada: ['CAN'],
  'United Kingdom': ['UK', 'GB'],
  Ireland: ['IE'],
  Germany: ['DE'],
  France: ['FR'],
  Netherlands: ['NL'],
  Spain: ['ES'],
  Portugal: ['PT'],
  Poland: ['PL'],
  Israel: ['IL'],
  'United Arab Emirates': ['UAE', 'AE'],
  Brazil: ['BR'],
  Mexico: ['MX'],
  Singapore: ['SG'],
  Australia: ['AU'],
  Japan: ['JP'],
};

const REGION_WORDS: [RegExp, Region][] = [
  [/\bemea\b/i, 'emea'],
  [/\bafrica\b/i, 'africa'],
  [/\b(europe|european union|eu)\b/i, 'europe'],
  [/\b(americas|north america|latin america|latam|amer|namer|noram)\b/i, 'americas'],
  [/\b(apac|asia|asia pacific|oceania)\b/i, 'apac'],
];

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const whole = (alternatives: string[], flags: string) =>
  new RegExp(`(?<![\\p{L}])(${alternatives.map(escapeRegExp).join('|')})(?![\\p{L}])`, flags);

const COUNTRIES = COUNTRIES_BY_REGION.flatMap(([regions, names]) =>
  names.map((name) => ({
    name,
    regions,
    words: whole([name, ...(OTHER_WORDS[name] ?? [])], 'iu'),
    codes: CODES[name] ? whole(CODES[name], 'u') : null,
  })),
);

/** The countries a piece of text names. */
export function countriesIn(text: string): string[] {
  return COUNTRIES.filter((c) => c.words.test(text) || c.codes?.test(text)).map((c) => c.name);
}

function regionsIn(text: string): Region[] {
  const cleaned = text.replace(/(south|central) africa\w*/gi, ' ');
  return REGION_WORDS.filter(([pattern]) => pattern.test(cleaned)).map(([, region]) => region);
}

/** Whether a job's location says South Africa: boards are mostly elsewhere, and only these and remote jobs are kept. */
export const isInSouthAfrica = (location: string) => countriesIn(location).includes('South Africa');

/** Remote, going by the words: Greenhouse has no field for it. */
export const saysRemote = (location: string) =>
  /\b(remote|anywhere|worldwide|global|work from home|wfh)\b/i.test(location);

/** Where the person may work: what they say, and where they live. A profile that says neither is taken as South Africa. */
export function workCountries(data: Pick<ProfileData, 'basics' | 'preferences'>): string[] {
  const stated = [...data.preferences.allowedToWorkIn, data.basics.location ?? ''].flatMap((text) =>
    countriesIn(/^[a-z]{2,3}$/i.test(text) ? text.toUpperCase() : text),
  );
  return stated.length ? [...new Set(stated)] : ['South Africa'];
}

/**
 * Whether the person could take a job there. A job that names places passes if any of them is open to the person; one
 * that names none passes (a remote job with no limit, or a South African town not on the list) and the scorer weighs it.
 * Since every country is listed, a town abroad that isn't is the one way through, and the boards drop those on-site.
 */
export function locationFits(job: Pick<NewJob, 'location'>, allowed: string[]): boolean {
  const countries = countriesIn(job.location);
  if (countries.some((country) => allowed.includes(country))) return true;
  const regions = regionsIn(job.location);
  const open = COUNTRIES.filter((c) => allowed.includes(c.name)).flatMap((c) => c.regions);
  if (regions.some((region) => open.includes(region))) return true;
  return countries.length === 0 && regions.length === 0;
}

// --- Seniority ---

function monthOf(date: string | null): number | null {
  const match = date?.match(/^(\d{4})(?:-(\d{1,2}))?/);
  if (!match) return null;
  return Number(match[1]) * 12 + (match[2] ? Number(match[2]) - 1 : 0);
}

/** Years worked, with overlapping jobs counted once. Null when the profile has no usable dates. */
export function yearsOfExperience(experience: ExperienceEntry[], now: Date): number | null {
  const today = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const spans = experience
    .flatMap((job) => {
      const start = monthOf(job.startDate);
      return start === null ? [] : [[start, monthOf(job.endDate) ?? today] as const];
    })
    .filter(([start, end]) => end >= start)
    .sort((a, b) => a[0] - b[0]);
  if (spans.length === 0) return null;
  let months = 0;
  let reached = -Infinity;
  for (const [start, end] of spans) {
    if (end > reached) months += end - Math.max(start, reached);
    reached = Math.max(reached, end);
  }
  return months / 12;
}

const ENTRY = /\b(intern|internship|graduate|learnership|trainee|apprentice|junior|jnr|jr)\b/i;
const SENIOR = /\b(senior|snr|sr|lead|principal|staff)\b/i;
const EXECUTIVE = /\b(head of|director|vice president|vp|chief|ceo|cto|cfo|coo|cio)\b/i;

/** Only drops what is clearly the wrong level. Someone aiming at that level by name always passes. */
export function seniorityFits(title: string, roles: string[], years: number | null): boolean {
  if (years === null) return true;
  const aiming = (level: RegExp) => roles.some((role) => level.test(role));
  if (EXECUTIVE.test(title)) return years >= 5 || aiming(EXECUTIVE);
  if (SENIOR.test(title)) return years >= 2 || aiming(SENIOR);
  if (ENTRY.test(title)) return years < 5 || aiming(ENTRY);
  return true;
}

/**
 * A job no source has listed for this long has closed. The posting date can't say: boards list only open jobs, some of
 * them months old, and aggregators stop listing a job a week after it was posted (they are asked for the last week).
 */
export const MAX_JOB_AGE_DAYS = 14;

/** Step 1 of ranking, apart from age, which the query does. */
export function jobFits(job: Pick<NewJob, 'title' | 'location'>, data: ProfileData, now: Date): boolean {
  return (
    locationFits(job, workCountries(data)) &&
    seniorityFits(job.title, data.roles, yearsOfExperience(data.experience, now))
  );
}

// --- Scores ---

/** Where a score's tier starts. */
export const TIER_FLOORS = { High: 70, Medium: 45 };

export function tierFor(score: number): JobTier {
  if (score >= TIER_FLOORS.High) return 'High';
  return score >= TIER_FLOORS.Medium ? 'Medium' : 'Low';
}

export const clampScore = (score: number) => Math.max(0, Math.min(100, Math.round(score)));

/** The most feedback can move a score. Feedback nudges; it doesn't overrule the reasons shown with the score. */
export const MAX_NUDGE = 10;
/** Two job ads closer than this are alike. Below it, similarity says nothing about taste. */
const ALIKE = 0.5;

/** Step 4 of ranking. The similarities are to the nearest saved and nearest not-for-me job; null when there are none. */
export function adjustScore(base: number, savedSimilarity: number | null, rejectedSimilarity: number | null): number {
  const pull = (similarity: number | null) => Math.max(0, (similarity ?? 0) - ALIKE) / (1 - ALIKE);
  return clampScore(base + MAX_NUDGE * (pull(savedSimilarity) - pull(rejectedSimilarity)));
}

/** The profile as the scorer sees it: what the person does and where they can work, not who they are. */
export function scoringProfile(data: ProfileData, now: Date): string {
  const years = yearsOfExperience(data.experience, now);
  const details = [
    data.basics.location ? `Lives in: ${data.basics.location}` : '',
    `May work in: ${workCountries(data).join(', ')}`,
    years === null ? '' : `Years of experience: ${Math.round(years)}`,
    data.preferences.expectedSalary ? `Expected salary: ${data.preferences.expectedSalary}` : '',
  ];
  return [...details.filter(Boolean), profileText(data)].join('\n');
}
