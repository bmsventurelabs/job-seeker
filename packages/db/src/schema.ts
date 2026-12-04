// Users and sessions from the auth module, then the app tables from the architecture plan's data model, which arrive
// with the phases that use them. pg-boss and Mastra keep their own tables in the `pgboss` and `mastra` schemas.
import type {
  ApplicationStatus,
  CoreField,
  SearchSchedule,
  SettingsSources,
  JobFeedbackAction,
  JobSource,
  JobTier,
  PageGuide,
  ParseStatus,
  ProfileData,
} from '@job-crawler/contracts';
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

/** openai/text-embedding-3-large through OpenRouter (@job-crawler/embeddings). */
export const EMBEDDING_DIMENSIONS = 3072;

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable('users', {
  id: id(),
  // Stored lower-cased, so the unique constraint is case-insensitive in practice.
  email: text('email').notNull().unique(),
  name: text('name'),
  avatarUrl: text('avatar_url'),
  /** When the person agreed to the privacy policy, and which version: the consent POPIA needs for the AI abroad. */
  privacyConsentAt: timestamp('privacy_consent_at', { withTimezone: true }),
  privacyPolicyVersion: text('privacy_policy_version'),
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

/**
 * A job from any source, shared by every user. Vectors of this size can't have an approximate index in pgvector, and
 * don't need one: the rule filters leave a few thousand rows, which an exact sort handles.
 */
export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    source: text('source').$type<JobSource>().notNull(),
    externalId: text('external_id').notNull(),
    url: text('url').notNull(),
    applyUrl: text('apply_url').notNull(),
    title: text('title').notNull(),
    company: text('company').notNull(),
    location: text('location').notNull(),
    remote: boolean('remote').notNull(),
    /** Rand a year; null when the source doesn't say, or says it in another currency. */
    salaryMin: integer('salary_min'),
    salaryMax: integer('salary_max'),
    description: text('description').notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    /** When a source last listed it: how a job that has closed drops out, as no source says so. */
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    /** Company + title + location, normalised: the same job from two sources is kept once. */
    dedupeKey: text('dedupe_key').notNull(),
    /** Null until embedded, and again when the job changes. */
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    /** For a job saved from a page: the one person who sees it. Null for jobs every user shares. */
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('jobs_source_external_id_idx').on(t.source, t.externalId),
    index('jobs_dedupe_key_idx').on(t.dedupeKey),
    index('jobs_added_by_idx').on(t.addedBy),
  ],
);

/** One row per profile per shortlisted job. */
export const jobScores = pgTable(
  'job_scores',
  {
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    /** What job-scorer said, before feedback. */
    baseScore: integer('base_score').notNull(),
    /** baseScore with feedback's nudge: what the person sees. */
    score: integer('score').notNull(),
    tier: text('tier').$type<JobTier>().notNull(),
    reasons: jsonb('reasons').$type<string[]>().notNull(),
    missingKeywords: jsonb('missing_keywords').$type<string[]>().notNull(),
    /** Which version of the profile this scored: a score lasts until the profile or the job changes. */
    profileHash: text('profile_hash').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.jobId] }), index('job_scores_job_id_idx').on(t.jobId)],
);

/** Saved / not for me; feeds the next ranking. */
export const jobFeedback = pgTable(
  'job_feedback',
  {
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    action: text('action').$type<JobFeedbackAction>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.jobId] }), index('job_feedback_job_id_idx').on(t.jobId)],
);

/** Answers the person gave a form, reused on every form that asks the same question. */
export const savedAnswers = pgTable(
  'saved_answers',
  {
    id: id(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    /** As the form asked it, without its required mark. Found again by @job-crawler/core's questionKey. */
    question: text('question').notNull(),
    answer: text('answer').notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex('saved_answers_profile_question_idx').on(t.profileId, t.question)],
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
    /** The free plan's daily limits (FREE_LIMITS): counted for everyone, enforced only on the free plan. */
    autofills: integer('autofills').notNull().default(0),
    coverLetters: integer('cover_letters').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

/**
 * The unlimited plan, paid monthly through PayFast. A row is made when the person starts a checkout; PayFast's
 * notifications fill in the rest. The plan is unlimited while paidUntil is ahead: each monthly payment moves it on, so a
 * failed payment simply lets it run out.
 */
export const subscriptions = pgTable(
  'subscriptions',
  {
    /** Sent to PayFast as m_payment_id, and back in every notification. */
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').$type<'pending' | 'active' | 'cancelled'>().notNull().default('pending'),
    /** PayFast's id for the subscription, from the first notification: what cancelling needs. */
    token: text('token'),
    paidUntil: timestamp('paid_until', { withTimezone: true }),
    /** The last payment counted (pf_payment_id): PayFast sends a notification again until it gets a 200. */
    lastPaymentId: text('last_payment_id'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index('subscriptions_user_id_idx').on(t.userId)],
);

/** The tracker. Kept when the job or profile it was made with is gone: it is the person's record of applying. */
export const applications = pgTable(
  'applications',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id').references(() => profiles.id, { onDelete: 'set null' }),
    jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    /** Copied from the job, or typed in: the row stands on its own. */
    title: text('title').notNull(),
    company: text('company').notNull(),
    url: text('url'),
    status: text('status').$type<ApplicationStatus>().notNull().default('applied'),
    appliedAt: date('applied_at').notNull(),
    followUpOn: date('follow_up_on'),
    notes: text('notes').notNull().default(''),
    /** The letter sent with it, copied from the profile's when it was added. */
    coverLetterPath: text('cover_letter_path'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('applications_user_id_idx').on(t.userId),
    uniqueIndex('applications_user_job_idx').on(t.userId, t.jobId),
  ],
);

/** The settings screen's choices; no row means the defaults (DEFAULT_SETTINGS). */
export const userSettings = pgTable('user_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  sources: jsonb('sources').$type<SettingsSources>().notNull(),
  search: text('search').$type<SearchSchedule>().notNull(),
  /** Null: no notifications for new jobs. */
  alertScore: integer('alert_score'),
  maxJobAgeDays: integer('max_job_age_days').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * What the page guide said about a page, by a hash of the page's outline (labels and buttons, never anyone's answers):
 * the same page of the same site costs no AI call the next time, for anyone.
 */
export const pageGuides = pgTable('page_guides', {
  key: text('key').primaryKey(),
  guide: jsonb('guide').$type<PageGuide>().notNull(),
  createdAt: createdAt(),
});
