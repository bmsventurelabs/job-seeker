// Users and sessions from the auth module, then the app tables from the architecture plan's data model, which arrive
// with the phases that use them. pg-boss and Mastra keep their own tables in the `pgboss` and `mastra` schemas.
import type { CoreField, ParseStatus, ProfileData } from '@job-seeker/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

/** openai/text-embedding-3-large through OpenRouter (@job-seeker/embeddings). */
export const EMBEDDING_DIMENSIONS = 3072;

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable('users', {
  id: id(),
  // Stored lower-cased, so the unique constraint is case-insensitive in practice.
  email: text('email').notNull().unique(),
  name: text('name'),
  avatarUrl: text('avatar_url'),
  createdAt: createdAt(),
});

// Every secret is stored as its SHA-256 (hex), never as given out.

/** A sign-in through an outside provider (Google), tied to a user. */
export const oauthAccounts = pgTable(
  'oauth_accounts',
  {
    provider: text('provider').notNull(),
    providerUserId: text('provider_user_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerUserId] }), index('oauth_accounts_user_id_idx').on(t.userId)],
);

/** The one-time hand-back to the extension after a browser sign-in, exchanged with the PKCE verifier. */
export const loginCodes = pgTable('login_codes', {
  codeHash: text('code_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  challenge: text('challenge').notNull(),
  createdAt: createdAt(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
});

/** A signed-in extension. The refresh token rotates on every use; only the current one's hash is kept. */
export const authSessions = pgTable(
  'auth_sessions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    refreshHash: text('refresh_hash').notNull(),
    deviceName: text('device_name'),
    createdAt: createdAt(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('auth_sessions_user_id_idx').on(t.userId)],
);

/** One person's profile for one kind of job. A user has any number; exactly one is active once they have any. */
export const profiles = pgTable(
  'profiles',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(false),
    data: jsonb('data').$type<ProfileData>().notNull(),
    /** The core fields still empty ("needs you"). */
    missing: jsonb('missing').$type<CoreField[]>().notNull().default([]),
    /** Of the saved profile, for matching. Null until the first embedding, and without an OpenRouter key. */
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    /** The bucket key. */
    cvFilePath: text('cv_file_path'),
    cvFileName: text('cv_file_name'),
    parseStatus: text('parse_status').$type<ParseStatus>().notNull().default('none'),
    parseError: text('parse_error'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('profiles_user_id_idx').on(t.userId),
    uniqueIndex('profiles_one_active_idx')
      .on(t.userId)
      .where(sql`${t.isActive}`),
  ],
);

/** A user's counts per day (South African time), which enforce the daily caps. */
export const usage = pgTable(
  'usage',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    aiCalls: integer('ai_calls').notNull().default(0),
    searches: integer('searches').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);
