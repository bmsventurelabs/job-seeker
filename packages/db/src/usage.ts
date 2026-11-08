import { and, eq, lt, sql } from 'drizzle-orm';
import type { Db } from './client';
import { usage } from './schema';

/** The most AI calls one user can make in a day: CV parsing, ranking and autofill together. */
export const DAILY_AI_CALLS = 100;

// South African time: the launch audience's "today".
const TODAY = sql`(now() at time zone 'Africa/Johannesburg')::date`;

/**
 * Counts one AI call against the user's day, unless they are at `limit`. Atomic, so parallel calls can't pass the cap.
 * → whether the call may go ahead.
 */
export async function takeAiCall(db: Db, userId: string, limit: number): Promise<boolean> {
  if (limit <= 0) return false;
  const rows = await db
    .insert(usage)
    .values({ userId, day: TODAY as unknown as string, aiCalls: 1 })
    .onConflictDoUpdate({
      target: [usage.userId, usage.day],
      set: { aiCalls: sql`${usage.aiCalls} + 1` },
      setWhere: and(eq(usage.userId, userId), lt(usage.aiCalls, limit)),
    })
    .returning({ aiCalls: usage.aiCalls });
  return rows.length > 0;
}
