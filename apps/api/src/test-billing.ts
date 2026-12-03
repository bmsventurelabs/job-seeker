import { type Db, schema } from '@job-crawler/db';

/** Puts a test user on the unlimited plan, paid for a month, as PayFast's first notification would. */
export async function makeUnlimited(db: Db, userId: string): Promise<void> {
  await db.insert(schema.subscriptions).values({
    userId,
    status: 'active',
    token: crypto.randomUUID(),
    paidUntil: new Date(Date.now() + 30 * 86_400_000),
  });
}
