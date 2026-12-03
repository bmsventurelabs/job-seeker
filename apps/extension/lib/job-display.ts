import type { JobSource, JobTier } from '@job-crawler/contracts';

const SOURCES: Record<JobSource, string> = {
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  jsearch: 'JSearch',
  // Adzuna's terms ask for this wording wherever its jobs are shown.
  adzuna: 'Jobs by Adzuna',
  tavily: 'Web search',
  page: 'Saved from a page',
};

export const sourceLabel = (source: JobSource): string => SOURCES[source];

/** The plan's wording: a fit score with reasons, never a prediction of an interview. */
export const fitLabel = (tier: JobTier): string => `${tier} fit`;

/** Where the job is, saying so when it's remote and the location doesn't. */
export function jobPlace(location: string, remote: boolean): string {
  const place = location.trim();
  if (!remote || /\bremote\b/i.test(place)) return place;
  return place ? `${place} · Remote` : 'Remote';
}

const DAY_MS = 86_400_000;

/** How long ago a job was posted. Some sources don't say, and a board can list a job for months. */
export function postedAgo(postedAt: string | null, now = Date.now()): string {
  if (!postedAt) return '';
  const days = Math.floor((now - new Date(postedAt).getTime()) / DAY_MS);
  if (days <= 0) return 'Today';
  if (days === 1) return '1 day ago';
  if (days < 60) return `${days} days ago`;
  return `${Math.floor(days / 30)} months ago`;
}

export const joined = (...parts: string[]): string => parts.filter(Boolean).join(' · ');
