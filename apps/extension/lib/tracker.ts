// What the tracker screen shows of the person's applications: the counts, the follow-ups due and the export.
import type { Application, ApplicationStatus } from '@job-crawler/contracts';
import { daysBetween } from '@job-crawler/core';

export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  applied: 'Applied',
  follow_up: 'Follow up',
  interview: 'Interview',
  offer: 'Offer',
  closed: 'Closed',
};

/** The mockup's four tiles. */
export const COUNTED: ApplicationStatus[] = ['applied', 'follow_up', 'interview', 'closed'];

export function counts(applications: Application[]): Record<ApplicationStatus, number> {
  const out: Record<ApplicationStatus, number> = { applied: 0, follow_up: 0, interview: 0, offer: 0, closed: 0 };
  for (const application of applications) out[application.status]++;
  return out;
}

/** Follow-ups whose day has come, the longest waiting first. An offer or a closed application needs none. */
export function due(applications: Application[], today: string): Application[] {
  return applications
    .filter((a) => a.followUpOn !== null && a.followUpOn <= today && a.status !== 'closed' && a.status !== 'offer')
    .sort((a, b) => a.followUpOn!.localeCompare(b.followUpOn!));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function ago(day: string, today: string): string {
  const days = daysBetween(day, today);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${plural(days, 'day')} ago`;
}

/** The line under a follow-up: how long it has waited. */
export function dueLine(application: Application, today: string): string {
  if (application.status === 'applied' || application.status === 'follow_up') {
    return `Applied ${ago(application.appliedAt, today)} · no reply`;
  }
  return `${STATUS_LABELS[application.status]} · follow-up due ${ago(application.followUpOn!, today)}`;
}

const MONTH_DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** "Nov 4", as the mockup shows a day. */
export const shortDay = (day: string): string => MONTH_DAY.format(new Date(`${day}T00:00:00Z`));

const cell = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
/** A cell a spreadsheet would read as a formula starts with one of these: it is kept as text. */
const safe = (value: string) => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

/** The tracker as a CSV file a spreadsheet opens. */
export function toCsv(applications: Application[]): string {
  const rows = [
    ['Role', 'Company', 'Status', 'Applied on', 'Follow up on', 'Link', 'Notes'],
    ...applications.map((a) => [
      a.title,
      a.company,
      STATUS_LABELS[a.status],
      a.appliedAt,
      a.followUpOn ?? '',
      a.url ?? '',
      a.notes,
    ]),
  ];
  return `${rows.map((row) => row.map((value) => cell(safe(value))).join(',')).join('\r\n')}\r\n`;
}
