// The hourly check behind the settings screen's "Notify me when a job scores over", and the tracker's follow-up
// reminders: the only things the extension does without being asked.
import type { Alerts } from '@job-crawler/contracts';

export const NOTIFY_ALARM = 'jobcrawler.alerts';
const KEY = 'jobcrawler.alerts';

interface Stored {
  /** The last check's `checkedAt`: jobs scored since then are new. */
  since: string;
  /** The day follow-ups were last mentioned: once a day is enough. */
  followUpsOn: string | null;
}

export interface AlertDeps {
  signedIn(): Promise<boolean>;
  alerts(since: string): Promise<Alerts>;
  storage: {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
  };
  notify(id: string, title: string, message: string): Promise<unknown>;
  /** YYYY-MM-DD in South Africa. */
  today(): string;
  now?: () => Date;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One check: notifies about what is new since the last one. The first check only sets the starting point. */
export async function checkAlerts({ signedIn, alerts, storage, notify, today, now = () => new Date() }: AlertDeps) {
  if (!(await signedIn())) return;
  const stored = (await storage.get(KEY))[KEY] as Stored | undefined;
  if (!stored) {
    await storage.set({ [KEY]: { since: now().toISOString(), followUpsOn: null } satisfies Stored });
    return;
  }

  const found = await alerts(stored.since);
  const day = today();
  if (found.jobs.length) {
    const [best] = found.jobs;
    await notify(
      `jobs-${found.checkedAt}`,
      found.jobs.length === 1 ? 'A new job fits you well' : `${found.jobs.length} new jobs fit you well`,
      found.jobs.length === 1
        ? `${best!.title} at ${best!.company} · ${best!.score}`
        : found.jobs.map((job) => `${job.title} at ${job.company} · ${job.score}`).join('\n'),
    );
  }
  const remind = found.followUpsDue > 0 && stored.followUpsOn !== day;
  if (remind) {
    await notify(
      `follow-ups-${day}`,
      `${plural(found.followUpsDue, 'follow-up', 'follow-ups')} due`,
      'Open the tracker to draft an email or mark it done.',
    );
  }
  await storage.set({
    [KEY]: { since: found.checkedAt, followUpsOn: remind ? day : stored.followUpsOn } satisfies Stored,
  });
}
