import { lt, or } from 'drizzle-orm';
import type { Db } from './client';
import { authSessions, loginCodes } from './schema';

const DAY_MS = 86_400_000;

/** The daily auth.cleanup job. Login codes are kept 1 day, dead sessions 30 days after they died. */
export async function deleteSpentAuth(db: Db, now = new Date()) {
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const codes = await db
    .delete(loginCodes)
    .where(lt(loginCodes.createdAt, ago(1)))
    .returning({ id: loginCodes.codeHash });
  const sessions = await db
    .delete(authSessions)
    .where(or(lt(authSessions.revokedAt, ago(30)), lt(authSessions.expiresAt, ago(30))))
    .returning({ id: authSessions.id });
  return { loginCodes: codes.length, sessions: sessions.length };
}
