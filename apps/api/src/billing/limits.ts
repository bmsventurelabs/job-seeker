// The free plan's limits (FREE_LIMITS), where each is used. The unlimited plan only counts.
import { FREE_LIMITS } from '@job-crawler/contracts';
import { type DailyCounter, type Db, isUnlimited, schema, takeDaily } from '@job-crawler/db';
import { count, eq } from 'drizzle-orm';
import { HttpError } from '../errors';

const UPGRADE = 'Upgrade to Unlimited in Settings';

export const planLimit = (message: string) => new HttpError(402, 'plan_limit', message);

const DAILY: Record<DailyCounter, { limit: number; message: string }> = {
  autofills: {
    limit: FREE_LIMITS.autofillsPerDay,
    message: `You’ve used today’s ${FREE_LIMITS.autofillsPerDay} free autofills. ${UPGRADE}, or try again tomorrow.`,
  },
  coverLetters: {
    limit: FREE_LIMITS.coverLettersPerDay,
    message: `You’ve used today’s ${FREE_LIMITS.coverLettersPerDay} free cover letters. ${UPGRADE}, or try again tomorrow.`,
  },
  searches: {
    limit: FREE_LIMITS.searchesPerDay,
    message: `The free plan searches once a day. ${UPGRADE}, or try again tomorrow.`,
  },
};

/** Counts one use of today's allowance, or refuses it with 402 on the free plan. */
export async function takeAllowance(db: Db, userId: string, counter: DailyCounter): Promise<void> {
  const { limit, message } = DAILY[counter];
  if (!(await takeDaily(db, userId, counter, limit))) throw planLimit(message);
}

/** Another profile, past the free plan's one. */
export async function checkProfileLimit(db: Db, userId: string): Promise<void> {
  const [row] = await db.select({ n: count() }).from(schema.profiles).where(eq(schema.profiles.userId, userId));
  if ((row?.n ?? 0) >= FREE_LIMITS.profiles && !(await isUnlimited(db, userId))) {
    throw planLimit(`The free plan has ${FREE_LIMITS.profiles} profile. ${UPGRADE} for more.`);
  }
}

/** Searching twice a day is the unlimited plan's. */
export async function checkSearchSchedule(db: Db, userId: string, search: string | undefined): Promise<void> {
  if (search === 'twice' && !(await isUnlimited(db, userId))) {
    throw planLimit(`Searching twice a day is part of Unlimited. ${UPGRADE}.`);
  }
}
