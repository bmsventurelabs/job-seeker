import { and, eq, gt, sql } from 'drizzle-orm';
import type { Db } from './client';
import { subscriptions, usage } from './schema';

// South African time: the launch audience's "today", as in usage.ts.
const TODAY = sql`(now() at time zone 'Africa/Johannesburg')::date`;

/** The free plan's daily counters. */
export type DailyCounter = 'autofills' | 'coverLetters' | 'searches';

/** paidUntil is the next billing day; PayFast retries a card that fails for a few days, so the plan waits for it. */
export const RENEWAL_GRACE_DAYS = 3;

/** On the unlimited plan: paid-for time still ahead, give or take the grace for a renewal on its way. */
export async function isUnlimited(db: Db, userId: string, now = new Date()): Promise<boolean> {
  const after = new Date(now.getTime() - RENEWAL_GRACE_DAYS * 86_400_000);
  const [row] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.userId, userId), gt(subscriptions.paidUntil, after)))
    .limit(1);
  return !!row;
}

/**
 * Counts one use against the person's day. On the free plan it's refused at `limit`, atomically, as takeAiCall does;
 * on the unlimited plan it is only counted. → whether it may go ahead.
 */
export async function takeDaily(db: Db, userId: string, counter: DailyCounter, limit: number): Promise<boolean> {
  const unlimited = await isUnlimited(db, userId);
  const column = usage[counter];
  const rows = await db
    .insert(usage)
    .values({ userId, day: TODAY as unknown as string, [counter]: 1 })
    .onConflictDoUpdate({
      target: [usage.userId, usage.day],
      set: { [counter]: sql`${column} + 1` },
      ...(unlimited ? {} : { setWhere: and(eq(usage.userId, userId), sql`${column} < ${limit}`) }),
    })
    .returning({ count: column });
  return rows.length > 0 && (unlimited || rows[0]!.count <= limit);
}

/** Today's counts, for the panel. */
export async function usageToday(db: Db, userId: string): Promise<Record<DailyCounter, number>> {
  const [row] = await db
    .select({ autofills: usage.autofills, coverLetters: usage.coverLetters, searches: usage.searches })
    .from(usage)
    .where(and(eq(usage.userId, userId), eq(usage.day, TODAY as unknown as string)));
  return row ?? { autofills: 0, coverLetters: 0, searches: 0 };
}
