// For apps/extension's end-to-end test only, like e2e-server.ts: a person with a profile and a ranked list, as the
// worker would have left them, and a stand-in for the worker's CV reader. Both are tested in apps/worker.
import { EMPTY_PROFILE_DATA, type JobSource, type JobTier, type ProfileData } from '@job-crawler/contracts';
import { missingFields, tierFor } from '@job-crawler/core';
import { type Db, schema } from '@job-crawler/db';
import type { Storage } from '@job-crawler/storage';
import { eq } from 'drizzle-orm';

const { jobs, jobScores, oauthAccounts, profiles, subscriptions, users } = schema;

const DAY_MS = 86_400_000;

interface SeedJob {
  source: JobSource;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  score: number;
  reasons: string[];
  missingKeywords: string[];
  description: string;
  ageDays: number | null;
}

const NAMED: SeedJob[] = [
  {
    source: 'greenhouse',
    title: 'Financial Accountant',
    company: 'Kitebird Labs',
    location: 'Remote',
    remote: true,
    score: 86,
    reasons: ['Eight years of month-end close match this role', 'IFRS reporting is your main experience'],
    missingKeywords: ['NetSuite', 'SaaS revenue recognition'],
    description: 'Own the month-end close.\nReport under IFRS.\nWork with a small, fully remote finance team.',
    ageDays: 2,
  },
  {
    source: 'lever',
    title: 'Senior Finance Business Partner',
    company: 'Lumen Health',
    location: 'Cape Town',
    remote: true,
    score: 79,
    reasons: ['Business partnering experience fits', 'Salary is in your range'],
    missingKeywords: [],
    description: 'Partner with clinical teams on budgets and forecasts.',
    ageDays: 1,
  },
  {
    source: 'jsearch',
    title: 'Management Accountant, Group Reporting and Consolidations for Southern Africa',
    company: 'Northwind Data and Logistics Holdings (Pty) Ltd',
    location: 'Sandton, Johannesburg, Gauteng',
    remote: false,
    score: 64,
    reasons: ['Asks for consolidations, which your CV only touches on'],
    missingKeywords: ['Consolidations', 'Power BI'],
    description: 'Prepare the group’s monthly management accounts.',
    ageDays: 4,
  },
  {
    source: 'adzuna',
    title: 'Bookkeeper',
    company: 'Bluegum Retail',
    location: 'Durban',
    remote: false,
    score: 52,
    reasons: ['More junior than your experience'],
    missingKeywords: ['Sage'],
    description: '',
    ageDays: 0,
  },
  {
    source: 'ashby',
    title: 'Payroll Administrator',
    company: 'Orbit Freight',
    location: 'Pretoria',
    remote: false,
    score: 28,
    reasons: ['Payroll is a small part of your experience'],
    missingKeywords: [],
    description: 'Run monthly payroll.',
    ageDays: null,
  },
];

/** Enough of them to need a second page. */
const FILLER: SeedJob[] = Array.from({ length: 50 }, (_, i) => ({
  source: 'lever',
  title: `Clerk ${i + 1}`,
  company: 'Filler Ltd',
  location: 'Bloemfontein',
  remote: false,
  score: 20,
  reasons: ['Not close to your experience'],
  missingKeywords: [],
  description: 'Filing.',
  ageDays: 3,
}));

/** The seeded person, with what autofill fills from: name, contacts, a current job and a CV file. */
export const SEEDED_PROFILE: ProfileData = {
  ...EMPTY_PROFILE_DATA,
  basics: {
    ...EMPTY_PROFILE_DATA.basics,
    fullName: 'Thandi Nkosi',
    email: 'thandi@example.com',
    phone: '+27 82 555 0101',
    location: 'Durban',
    linkedinUrl: 'https://www.linkedin.com/in/thandi-nkosi',
  },
  roles: ['Financial Accountant'],
  skills: ['IFRS', 'Month-end close'],
  experience: [
    {
      title: 'Financial Accountant',
      company: 'Bluegum Retail',
      location: 'Durban',
      startDate: '2020-02',
      endDate: null,
      description: 'Ran the month-end close for four shops.',
    },
  ],
};
export const SEEDED_CV_NAME = 'Thandi Nkosi CV.pdf';

/**
 * The person, their ranked jobs, and their CV in the bucket. Some of the jobs apply on the saved-down forms the
 * test server serves from `pagesUrl` (apps/extension/e2e/pages): one per adapter, and a page with no form.
 */
export async function seedJobs(db: Db, storage: Storage, pagesUrl: string): Promise<void> {
  const [user] = await db.insert(users).values({ email: 'e2e@example.com', name: 'E2E' }).returning();
  await db.insert(oauthAccounts).values({ provider: 'google', providerUserId: 'e2e', userId: user!.id });
  // On the unlimited plan: the tests make several profiles and fill many forms. settings.spec.ts tries the free plan.
  await db.insert(subscriptions).values({
    userId: user!.id,
    status: 'active',
    token: 'e2e-subscription',
    paidUntil: new Date(Date.now() + 30 * DAY_MS),
  });
  const [profile] = await db
    .insert(profiles)
    .values({
      userId: user!.id,
      name: 'Accountant',
      isActive: true,
      data: SEEDED_PROFILE,
      missing: missingFields(SEEDED_PROFILE),
      cvFileName: SEEDED_CV_NAME,
      parseStatus: 'ready',
    })
    .returning();
  const cvKey = `cv/${user!.id}/${profile!.id}/cv`;
  await storage.put(cvKey, '%PDF-1.4 Thandi Nkosi, Financial Accountant', { contentType: 'application/octet-stream' });
  await db.update(profiles).set({ cvFilePath: cvKey }).where(eq(profiles.id, profile!.id));
  // By the job's place in the seed: the named jobs, then Clerks 6 to 10 (unique as text, but for Clerk 1 in Clerk 10).
  const forms: Record<number, string> = {
    0: `${pagesUrl}/greenhouse.html`,
    1: `${pagesUrl}/lever.html`,
    2: `${pagesUrl}/no-form.html`,
    3: `${pagesUrl}/workday.html`,
    4: `${pagesUrl}/generic.html`,
    10: `${pagesUrl}/ashby.html`,
    11: `${pagesUrl}/jobs/apply/2398100/`,
    12: `${pagesUrl}/pnet.html`,
    13: `${pagesUrl}/successfactors.html`,
    // Clerk 10: an ad that opens the application in a new tab, behind a sign-in, on a form no adapter knows.
    14: `${pagesUrl}/flow/board.html`,
  };

  const now = Date.now();
  for (const [i, job] of [...NAMED, ...FILLER].entries()) {
    const [row] = await db
      .insert(jobs)
      .values({
        source: job.source,
        externalId: `e2e-${i}`,
        url: `https://jobs.example.com/${i}`,
        applyUrl: forms[i] ?? `https://jobs.example.com/${i}/apply`,
        title: job.title,
        company: job.company,
        location: job.location,
        remote: job.remote,
        description: job.description,
        postedAt: job.ageDays === null ? null : new Date(now - job.ageDays * DAY_MS),
        dedupeKey: `e2e-${i}`,
      })
      .returning();
    const tier: JobTier = tierFor(job.score);
    await db.insert(jobScores).values({
      profileId: profile!.id,
      jobId: row!.id,
      baseScore: job.score,
      score: job.score,
      tier,
      reasons: job.reasons,
      missingKeywords: job.missingKeywords,
      profileHash: 'e2e',
    });
  }
}

/** What the stand-in CV reader "finds": phone, education and salary are left for the person. */
export const STAND_IN_CV: ProfileData = {
  basics: {
    fullName: 'Thandi Mokoena',
    email: 'thandi@example.com',
    phone: null,
    location: 'Durban',
    linkedinUrl: null,
    websiteUrl: null,
    summary: 'Bookkeeper for small retailers.',
  },
  roles: ['Bookkeeper'],
  skills: ['Sage', 'Excel', 'Payroll'],
  experience: [
    {
      title: 'Bookkeeper',
      company: 'Bluegum Retail',
      location: 'Durban',
      startDate: '2019',
      endDate: null,
      description: 'Kept the books for four shops.',
    },
  ],
  education: [],
  preferences: { expectedSalary: null, noticePeriod: '1 month', allowedToWorkIn: ['South Africa'] },
};

/**
 * Stands in for the worker's parse-cv (tested in apps/worker): the CV must have reached the bucket, and a file
 * named "unreadable…" fails as an empty PDF would.
 */
export async function standInParse(db: Db, storage: Storage, profileId: string): Promise<void> {
  const [row] = await db.select().from(profiles).where(eq(profiles.id, profileId));
  if (!row) return;
  const fail = (parseError: string) =>
    db.update(profiles).set({ parseStatus: 'failed', parseError }).where(eq(profiles.id, profileId));
  const file = row.cvFilePath ? await storage.get(row.cvFilePath) : null;
  if (!file?.length) return void (await fail('The upload never reached the bucket.'));
  if (row.cvFileName?.startsWith('unreadable')) return void (await fail('This file has no text in it.'));
  await db
    .update(profiles)
    .set({ data: STAND_IN_CV, missing: missingFields(STAND_IN_CV), parseStatus: 'ready', parseError: null })
    .where(eq(profiles.id, profileId));
}
