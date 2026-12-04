import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  AutofillStep,
  EMPTY_PROFILE_DATA,
  ErrorResponse,
  type FormField,
  PageGuide,
  type PageOutline,
  SuggestedAnswer,
} from '@job-crawler/contracts';
import { createDatabase, type Database, ping, schema } from '@job-crawler/db';
import { createTestDatabase, postgresAvailable, type TestDatabase } from '@job-crawler/db/testing';
import { createMockModel } from '@mastra/core/test-utils/llm-mock';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { createApp } from '../app';
import { CONSENTED } from '../test-consent';
import { AccessTokens } from '../auth/tokens';
import { createMastra } from '../mastra';
import type { FormFillerOutput } from '../mastra/autofill';

const available = await postgresAvailable();
const SECRET = 'x'.repeat(32);
const PUBLIC_URL = 'http://api.test';
const CAP = 3;
const { jobs, profiles, savedAnswers, usage, users } = schema;

/** A stand-in for Claude: says what the test sets, and records what it was asked. */
function fakeModel() {
  const state = {
    output: { answers: [] } as z.infer<typeof FormFillerOutput>,
    prompts: [] as string[],
    failure: null as Error | null,
  };
  const base = createMockModel({ mockText: {}, version: 'v2' }) as unknown as Record<
    'doGenerate' | 'doStream',
    (...args: unknown[]) => Promise<unknown>
  >;
  for (const method of ['doGenerate', 'doStream'] as const) {
    base[method] = async (...args) => {
      state.prompts.push(JSON.stringify(args));
      if (state.failure) throw state.failure;
      const now = createMockModel({ mockText: state.output, version: 'v2' }) as unknown as typeof base;
      return now[method](...args);
    };
  }
  return { model: base as never, state };
}

/** A stand-in for the writer: replies with the test's text, and records what it was asked. */
function fakeWriter() {
  const state = { text: '', prompts: [] as string[] };
  const base = createMockModel({ mockText: '', version: 'v2' }) as unknown as Record<
    'doGenerate' | 'doStream',
    (...args: unknown[]) => Promise<unknown>
  >;
  for (const method of ['doGenerate', 'doStream'] as const) {
    base[method] = async (...args) => {
      state.prompts.push(JSON.stringify(args));
      const now = createMockModel({ mockText: state.text, version: 'v2' }) as unknown as typeof base;
      return now[method](...args);
    };
  }
  return { model: base as never, state };
}

const field = (over: Partial<FormField> & Pick<FormField, 'id' | 'label'>): FormField => ({
  kind: 'text',
  required: false,
  options: [],
  ...over,
});

const VISA = field({
  id: 'q-visa',
  label: 'Will you require visa sponsorship?*',
  kind: 'select',
  required: true,
  options: ['Yes', 'No'],
});
const NOTICE = field({ id: 'q-notice', label: 'Notice period', required: true });
const WHY = field({ id: 'q-why', label: 'Why do you want to work here?', kind: 'textarea' });
const GENDER = field({ id: 'gender', label: 'Gender', kind: 'select', options: ['Female', 'Male'] });
const COVER = field({ id: 'cover_letter', label: 'Cover Letter', kind: 'file' });
const HEARD = field({ id: 'q-heard', label: 'How did you hear about us?', required: true });

describe.skipIf(!available)('autofill (Postgres)', () => {
  let testDb: TestDatabase;
  let database: Database;
  let ai: ReturnType<typeof createMastra>;
  let server: Server;
  let base: string;
  const fake = fakeModel();
  const writer = fakeWriter();
  const agentErrors: unknown[] = [];

  beforeAll(async () => {
    testDb = await createTestDatabase();
    database = createDatabase(testDb.url, { max: 3 });
    ai = createMastra(testDb.url, {
      db: database.db,
      model: fake.model,
      writerModel: writer.model,
      dailyAiCalls: CAP,
      onAgentError: (err) => agentErrors.push(err),
    });
    const app = createApp({
      logger: pino({ level: 'silent' }),
      version: 'test',
      checkDb: () => ping(database.db),
      auth: { db: database.db, publicUrl: PUBLIC_URL, jwtSecret: SECRET, extensionIds: ['a'.repeat(32)] },
      autofill: { db: database.db, runs: ai.autofill, suggest: ai.suggestAnswer, guide: ai.pageGuide },
    });
    await new Promise<void>((resolve) => (server = app.listen(0, () => resolve())));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await ai?.close();
    await database?.close();
    await testDb?.drop();
  });

  beforeEach(() => {
    fake.state.output = { answers: [] };
    fake.state.prompts.length = 0;
    fake.state.failure = null;
    writer.state.text = '';
    writer.state.prompts.length = 0;
    agentErrors.length = 0;
  });

  async function signIn() {
    const [user] = await database.db
      .insert(users)
      .values({ email: `${crypto.randomUUID()}@example.com`, ...CONSENTED })
      .returning();
    const [profile] = await database.db
      .insert(profiles)
      .values({
        userId: user!.id,
        name: 'Finance',
        isActive: true,
        data: {
          ...EMPTY_PROFILE_DATA,
          basics: { ...EMPTY_PROFILE_DATA.basics, fullName: 'Thandi Nkosi', email: 'thandi@example.com' },
          skills: ['IFRS'],
        },
      })
      .returning();
    const token = await new AccessTokens(SECRET, PUBLIC_URL).sign({ userId: user!.id, sessionId: crypto.randomUUID() });
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const start = async (fields: FormField[], jobId: string | null = null) => {
      const res = await call('POST', `/profiles/${profile!.id}/autofill`, { jobId, fields });
      expect(res.status).toBe(200);
      return AutofillStep.parse(await res.json());
    };
    const answer = async (runId: string, reply: string, save = false) => {
      const res = await call('POST', `/autofill/${runId}/answer`, { answer: reply, save });
      expect(res.status).toBe(200);
      return AutofillStep.parse(await res.json());
    };
    const suggest = (question: string, jobId: string | null = null) =>
      call('POST', `/profiles/${profile!.id}/answer-suggestion`, { jobId, question });
    return { userId: user!.id, profileId: profile!.id, call, start, answer, suggest };
  }

  it('needs sign-in', async () => {
    const res = await fetch(`${base}/profiles/${crypto.randomUUID()}/autofill`, { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('drafts what it can, then asks each required field in turn, and saves the answers asked to be saved', async () => {
    const user = await signIn();
    fake.state.output = {
      answers: [
        { fieldId: VISA.id, answer: '' },
        { fieldId: NOTICE.id, answer: '' },
        { fieldId: WHY.id, answer: 'I have closed the books for a fully remote team for six years.' },
        { fieldId: HEARD.id, answer: '' },
        // Not a field it was given: dropped.
        { fieldId: 'made-up', answer: 'x' },
      ],
    };
    const first = await user.start([VISA, NOTICE, WHY, GENDER, COVER, HEARD]);
    expect(first.answers).toEqual([
      { fieldId: WHY.id, value: 'I have closed the books for a fully remote team for six years.', source: 'ai' },
    ]);
    expect(first.question).toEqual(VISA);
    expect(first.left).toEqual([GENDER.id, COVER.id]);
    // Files and demographic questions never reach the model.
    expect(fake.state.prompts.join()).not.toContain('Gender');
    expect(fake.state.prompts.join()).not.toContain('Cover Letter');

    const second = await user.answer(first.runId, 'no', true);
    expect(second.question).toEqual(NOTICE);
    expect(second.answers).toContainEqual({ fieldId: VISA.id, value: 'No', source: 'you' });

    const third = await user.answer(first.runId, '1 month');
    expect(third.question).toEqual(HEARD);
    const done = await user.answer(first.runId, 'A friend', true);
    expect(done.question).toBeNull();
    expect(done.answers.map((a) => a.fieldId)).toEqual([WHY.id, VISA.id, NOTICE.id, HEARD.id]);

    const saved = await database.db
      .select({ question: savedAnswers.question, answer: savedAnswers.answer })
      .from(savedAnswers)
      .where(eq(savedAnswers.profileId, user.profileId));
    expect(saved).toEqual(
      expect.arrayContaining([
        { question: 'Will you require visa sponsorship?', answer: 'No' },
        { question: 'How did you hear about us?', answer: 'A friend' },
      ]),
    );
    expect(saved).toHaveLength(2);

    // The next form that asks gets the saved answers, without asking the model about them.
    fake.state.prompts.length = 0;
    const next = await user.start([
      field({ ...VISA, id: 'other-visa', label: 'Will you require visa sponsorship? *', options: ['Yes', 'No'] }),
      field({ id: 'other-heard', label: 'How did you hear about us', required: true }),
    ]);
    expect(next.question).toBeNull();
    expect(next.answers).toEqual([
      { fieldId: 'other-visa', value: 'No', source: 'saved' },
      { fieldId: 'other-heard', value: 'A friend', source: 'saved' },
    ]);
    expect(fake.state.prompts).toEqual([]);
  });

  it('asks a choice again when the answer is none of its options', async () => {
    const user = await signIn();
    const first = await user.start([VISA]);
    const again = await user.answer(first.runId, 'Maybe');
    expect(again.question).toEqual(VISA);
    expect(again.answers).toEqual([]);
  });

  it('keeps a choice the model made up out of the form', async () => {
    const user = await signIn();
    fake.state.output = { answers: [{ fieldId: VISA.id, answer: 'Absolutely not' }] };
    expect((await user.start([VISA])).question).toEqual(VISA);
  });

  it('sends the job and the profile, but not the person’s name or contact details', async () => {
    const user = await signIn();
    const [job] = await database.db
      .insert(jobs)
      .values({
        source: 'greenhouse',
        externalId: crypto.randomUUID(),
        url: 'https://example.com/job',
        applyUrl: 'https://example.com/apply',
        title: 'Financial Accountant',
        company: 'Kitebird Labs',
        location: 'Remote',
        remote: true,
        description: 'Own the month-end close.',
        dedupeKey: crypto.randomUUID(),
      })
      .returning();
    await user.start([WHY], job!.id);
    const prompt = fake.state.prompts.join();
    expect(prompt).toContain('Kitebird Labs');
    expect(prompt).toContain('Own the month-end close.');
    expect(prompt).toContain('IFRS');
    expect(prompt).not.toContain('Thandi');
    expect(prompt).not.toContain('thandi@example.com');
  });

  it('asks the person when the model fails, rather than failing the form', async () => {
    const user = await signIn();
    fake.state.failure = new Error('overloaded');
    const step = await user.start([NOTICE, WHY]);
    expect(step.question).toEqual(NOTICE);
    expect(step.left).toEqual([WHY.id]);
    expect(agentErrors).toHaveLength(1);
  });

  it('stops calling the model at the daily cap', async () => {
    const user = await signIn();
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
    await database.db.insert(usage).values({ userId: user.userId, day: today, aiCalls: CAP });
    const step = await user.start([NOTICE]);
    expect(step.question).toEqual(NOTICE);
    expect(fake.state.prompts).toEqual([]);
  });

  it('refuses an answer to a form that is done', async () => {
    const user = await signIn();
    const step = await user.start([WHY]);
    expect(step.question).toBeNull();
    const res = await user.call('POST', `/autofill/${step.runId}/answer`, { answer: 'x', save: false });
    expect(res.status).toBe(409);
  });

  describe('suggested answers', () => {
    const REMOTE = 'Tell us about your experience working in a remote environment. What has worked well for you?';

    it('drafts an answer from the profile and the job, without the person’s name or contact details', async () => {
      const user = await signIn();
      const [job] = await database.db
        .insert(jobs)
        .values({
          source: 'greenhouse',
          externalId: crypto.randomUUID(),
          url: 'https://example.com/job',
          applyUrl: 'https://example.com/apply',
          title: 'Financial Accountant',
          company: 'Kitebird Labs',
          location: 'Remote',
          remote: true,
          description: 'A remote team that closes the books together.',
          dedupeKey: crypto.randomUUID(),
        })
        .returning();
      writer.state.text = 'I kept IFRS reporting on track from home by [how you kept in touch].';
      const res = await user.suggest(`${REMOTE} *`, job!.id);
      expect(res.status).toBe(200);
      expect(SuggestedAnswer.parse(await res.json()).answer).toBe(writer.state.text);
      const prompt = writer.state.prompts.join();
      expect(prompt).toContain('working in a remote environment');
      expect(prompt).toContain('A remote team that closes the books together.');
      expect(prompt).toContain('IFRS');
      expect(prompt).not.toContain('Thandi');
      expect(prompt).not.toContain('thandi@example.com');
    });

    it('gives no answer to what is the person’s own to answer', async () => {
      const user = await signIn();
      writer.state.text = 'NONE';
      const res = await user.suggest('Do you have a criminal record?');
      expect(SuggestedAnswer.parse(await res.json()).answer).toBe('');
      // Who they are never reaches the model.
      writer.state.prompts.length = 0;
      const gender = await user.suggest('Gender');
      expect(SuggestedAnswer.parse(await gender.json()).answer).toBe('');
      expect(writer.state.prompts).toEqual([]);
    });

    it('stops at the daily cap', async () => {
      const user = await signIn();
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
      await database.db.insert(usage).values({ userId: user.userId, day: today, aiCalls: CAP });
      const res = await user.suggest(REMOTE);
      expect(res.status).toBe(429);
      expect(writer.state.prompts).toEqual([]);
    });

    it('answers 404 for someone else’s profile', async () => {
      const owner = await signIn();
      const stranger = await signIn();
      const res = await stranger.call('POST', `/profiles/${owner.profileId}/answer-suggestion`, {
        jobId: null,
        question: REMOTE,
      });
      expect(res.status).toBe(404);
      expect(writer.state.prompts).toEqual([]);
    });
  });

  describe('page guide', () => {
    const outline = (title: string): PageOutline => ({
      url: 'https://careers.example.com/job/48213/apply',
      title,
      headings: ['Apply'],
      dialogs: [],
      hasPassword: false,
      hasCaptcha: false,
      hasMedia: false,
      fields: [
        { id: '#role', label: 'Job title / role', kind: 'text', required: true, options: [], filled: false },
        { id: '#why', label: 'Why this job?', kind: 'textarea', required: false, options: [], filled: true },
      ],
      actions: [
        { ref: 'a1', label: 'Save and continue', opensHost: null, inDialog: false },
        { ref: 'a2', label: 'Submit application', opensHost: null, inDialog: false },
      ],
    });
    const guide = (user: Awaited<ReturnType<typeof signIn>>, page: PageOutline) =>
      user.call('POST', '/page-guide', { outline: page });

    it('reads a page against its own buttons and fields, and keeps the reading for the next visit', async () => {
      const user = await signIn();
      fake.state.output = {
        kind: 'application',
        message: 'Fill in the form, then continue.',
        nextRef: 'a1',
        fields: [
          { id: '#role', use: 'profile', key: 'currentTitle' },
          { id: '#nope', use: 'profile', key: 'email' },
        ],
      } as never;
      const res = await guide(user, outline('Apply · Analyst'));
      expect(res.status).toBe(200);
      expect(PageGuide.parse(await res.json())).toEqual({
        kind: 'application',
        message: 'Fill in the form, then continue.',
        next: { ref: 'a1', label: 'Save and continue', opensHost: null },
        fields: [
          { id: '#role', use: 'profile', key: 'currentTitle' },
          // Not said: the person's.
          { id: '#why', use: 'left', key: null },
        ],
      });
      expect(fake.state.prompts.join()).toContain('Job title / role');

      // The same page on another visit, another job number and a value typed in: no model, no AI call counted.
      fake.state.prompts.length = 0;
      const again = outline('Apply · Analyst');
      again.url = 'https://careers.example.com/job/99/apply';
      again.fields[0]!.filled = true;
      const other = await signIn();
      expect((await guide(other, again)).status).toBe(200);
      expect(fake.state.prompts).toEqual([]);
      expect(await database.db.select().from(usage).where(eq(usage.userId, other.userId))).toEqual([]);
    });

    it('never offers a button that submits', async () => {
      const user = await signIn();
      fake.state.output = { kind: 'review', message: 'Send it.', nextRef: 'a2', fields: [] } as never;
      const res = await guide(user, outline('Review · Analyst'));
      expect(PageGuide.parse(await res.json()).next).toBeNull();
    });

    it('stops at the daily cap', async () => {
      const user = await signIn();
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
      await database.db.insert(usage).values({ userId: user.userId, day: today, aiCalls: CAP });
      expect((await guide(user, outline('Capped'))).status).toBe(429);
      expect(fake.state.prompts).toEqual([]);
    });

    it('refuses what isn’t an outline, and anyone signed out', async () => {
      const user = await signIn();
      expect((await user.call('POST', '/page-guide', { outline: { url: 'x' } })).status).toBe(400);
      const res = await fetch(`${base}/page-guide`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outline: outline('Signed out') }),
      });
      expect(res.status).toBe(401);
    });
  });

  describe('saved answers', () => {
    it('keeps the person’s answer for the next form that asks', async () => {
      const user = await signIn();
      const put = await user.call('PUT', `/profiles/${user.profileId}/saved-answers`, {
        question: 'Notice period *',
        answer: '1 month',
      });
      expect(put.status).toBe(204);
      // Kept again, it replaces the first.
      await user.call('PUT', `/profiles/${user.profileId}/saved-answers`, {
        question: 'Notice period',
        answer: '2 weeks',
      });
      const step = await user.start([NOTICE]);
      expect(step.answers).toEqual([{ fieldId: NOTICE.id, value: '2 weeks', source: 'saved' }]);
    });

    it('answers 404 for someone else’s profile', async () => {
      const owner = await signIn();
      const stranger = await signIn();
      const res = await stranger.call('PUT', `/profiles/${owner.profileId}/saved-answers`, {
        question: 'Notice period',
        answer: 'Stolen',
      });
      expect(res.status).toBe(404);
      expect(await database.db.select().from(savedAnswers).where(eq(savedAnswers.answer, 'Stolen'))).toEqual([]);
    });
  });

  describe('ownership', () => {
    it('answers 404 for someone else’s profile', async () => {
      const owner = await signIn();
      const stranger = await signIn();
      const res = await stranger.call('POST', `/profiles/${owner.profileId}/autofill`, { jobId: null, fields: [] });
      expect(res.status).toBe(404);
      expect(ErrorResponse.parse(await res.json()).error.code).toBe('not_found');
    });

    it('answers 404 to anyone else’s answer, and the question stays for its owner', async () => {
      const owner = await signIn();
      const stranger = await signIn();
      const step = await owner.start([NOTICE]);
      const res = await stranger.call('POST', `/autofill/${step.runId}/answer`, { answer: 'Stolen', save: true });
      expect(res.status).toBe(404);
      expect((await owner.answer(step.runId, '2 weeks')).answers).toEqual([
        { fieldId: NOTICE.id, value: '2 weeks', source: 'you' },
      ]);
      const stolen = await database.db.select().from(savedAnswers).where(eq(savedAnswers.answer, 'Stolen'));
      expect(stolen).toEqual([]);
    });

    it('answers 404 to a run that doesn’t exist', async () => {
      const user = await signIn();
      const res = await user.call('POST', `/autofill/${crypto.randomUUID()}/answer`, { answer: 'x', save: false });
      expect(res.status).toBe(404);
      expect((await user.call('POST', '/autofill/not-an-id/answer', { answer: 'x', save: false })).status).toBe(404);
    });
  });

  it('refuses bad input', async () => {
    const user = await signIn();
    const res = await user.call('POST', `/profiles/${user.profileId}/autofill`, {
      jobId: null,
      fields: [{ id: 'x', label: '', kind: 'text', required: false, options: [] }],
    });
    expect(res.status).toBe(400);
  });
});
