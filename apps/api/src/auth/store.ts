import { type Db, schema } from '@job-crawler/db';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { hashSecret, randomToken, safeEqual, verifierMatches } from './crypto';
import { makeRefreshToken, parseRefreshToken } from './tokens';

const { users, oauthAccounts, loginCodes, authSessions } = schema;

export const LOGIN_CODE_MS = 60_000;
/** Sliding: every refresh moves the end 30 days out, so an extension in use stays signed in. */
export const SESSION_MS = 30 * 24 * 3_600_000;

export type User = typeof users.$inferSelect;
export interface Profile {
  name?: string | null;
  avatarUrl?: string | null;
}

export type RotateResult =
  { ok: true; userId: string; sessionId: string; refreshToken: string } | { ok: false; reason: 'invalid' | 'reuse' };

/** All auth reads and writes. `now` comes from the caller so tests can move time. */
export class AuthStore {
  constructor(private readonly db: Db) {}

  getUser(id: string): Promise<User | undefined> {
    return this.db.query.users.findFirst({ where: eq(users.id, id) });
  }

  /**
   * A Google sign-in: the user already linked to this Google account, else the user with its (verified)
   * email, which is then linked, else a new user.
   */
  async userByGoogle(sub: string, email: string, profile: Profile): Promise<User> {
    return this.db.transaction(async (tx) => {
      const linked = await tx
        .select({ user: users })
        .from(oauthAccounts)
        .innerJoin(users, eq(users.id, oauthAccounts.userId))
        .where(and(eq(oauthAccounts.provider, 'google'), eq(oauthAccounts.providerUserId, sub)));
      if (linked[0]) return linked[0].user;
      const user = await upsertUser(tx, email, profile);
      await tx
        .insert(oauthAccounts)
        .values({ provider: 'google', providerUserId: sub, userId: user.id })
        .onConflictDoNothing();
      return user;
    });
  }

  // Login codes: the browser sign-in's one-time hand-back to the extension.

  async createLoginCode(userId: string, challenge: string, now: Date): Promise<string> {
    const code = randomToken();
    await this.db.insert(loginCodes).values({
      codeHash: hashSecret(code),
      userId,
      challenge,
      createdAt: now,
      expiresAt: new Date(now.getTime() + LOGIN_CODE_MS),
    });
    return code;
  }

  /** Uses the code up (even when the verifier is wrong, so a stolen code is good for one try) → its user. */
  async useLoginCode(code: string, verifier: string, now: Date): Promise<string | null> {
    const [row] = await this.db
      .update(loginCodes)
      .set({ usedAt: now })
      .where(and(eq(loginCodes.codeHash, hashSecret(code)), isNull(loginCodes.usedAt), gt(loginCodes.expiresAt, now)))
      .returning();
    if (!row || !verifierMatches(verifier, row.challenge)) return null;
    return row.userId;
  }

  // Sessions and refresh tokens.

  async createSession(userId: string, deviceName: string | undefined, now: Date) {
    const [session] = await this.db
      .insert(authSessions)
      .values({
        userId,
        // Replaced right below: the token needs the session's id.
        refreshHash: '',
        deviceName: deviceName ?? null,
        createdAt: now,
        lastUsedAt: now,
        expiresAt: new Date(now.getTime() + SESSION_MS),
      })
      .returning({ id: authSessions.id });
    const { token, secret } = makeRefreshToken(session!.id);
    await this.db
      .update(authSessions)
      .set({ refreshHash: hashSecret(secret) })
      .where(eq(authSessions.id, session!.id));
    return { sessionId: session!.id, refreshToken: token };
  }

  /**
   * Swaps a refresh token for the next one. A token that was already swapped (reuse: someone else has a
   * copy, or two refreshes raced) revokes the whole session.
   */
  async rotate(refreshToken: string, now: Date): Promise<RotateResult> {
    const parsed = parseRefreshToken(refreshToken);
    if (!parsed) return { ok: false, reason: 'invalid' };
    const session = await this.db.query.authSessions.findFirst({ where: eq(authSessions.id, parsed.sessionId) });
    if (!session || session.revokedAt || session.expiresAt <= now) return { ok: false, reason: 'invalid' };

    const presented = hashSecret(parsed.secret);
    if (!safeEqual(presented, session.refreshHash)) {
      await this.revoke(session.id, now);
      return { ok: false, reason: 'reuse' };
    }
    const next = makeRefreshToken(session.id);
    // Conditional on the old hash, so of two concurrent refreshes only one wins and the other is reuse.
    const swapped = await this.db
      .update(authSessions)
      .set({
        refreshHash: hashSecret(next.secret),
        lastUsedAt: now,
        expiresAt: new Date(now.getTime() + SESSION_MS),
      })
      .where(
        and(eq(authSessions.id, session.id), eq(authSessions.refreshHash, presented), isNull(authSessions.revokedAt)),
      )
      .returning({ id: authSessions.id });
    if (!swapped.length) {
      await this.revoke(session.id, now);
      return { ok: false, reason: 'reuse' };
    }
    return { ok: true, userId: session.userId, sessionId: session.id, refreshToken: next.token };
  }

  /** Sign-out: revokes the session if this is its current refresh token. */
  async revokeByToken(refreshToken: string, now: Date): Promise<void> {
    const parsed = parseRefreshToken(refreshToken);
    if (!parsed) return;
    await this.db
      .update(authSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(authSessions.id, parsed.sessionId),
          eq(authSessions.refreshHash, hashSecret(parsed.secret)),
          isNull(authSessions.revokedAt),
        ),
      );
  }

  async revoke(sessionId: string, now: Date): Promise<void> {
    await this.db
      .update(authSessions)
      .set({ revokedAt: now })
      .where(and(eq(authSessions.id, sessionId), isNull(authSessions.revokedAt)));
  }
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

async function upsertUser(db: Tx, email: string, profile: Profile): Promise<User> {
  const [user] = await db
    .insert(users)
    .values({ email, name: profile.name ?? null, avatarUrl: profile.avatarUrl ?? null })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        name: sql`coalesce(${users.name}, excluded.name)`,
        avatarUrl: sql`coalesce(${users.avatarUrl}, excluded.avatar_url)`,
      },
    })
    .returning();
  return user!;
}
