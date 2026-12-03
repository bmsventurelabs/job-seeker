import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Billing, Checkout, EMPTY_PROFILE_DATA, ErrorResponse, FREE_LIMITS } from '@job-crawler/contracts';
import { createDatabase, type Database, ping, schema } from '@job-crawler/db';
import { createTestDatabase, postgresAvailable, type TestDatabase } from '@job-crawler/db/testing';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { AccessTokens } from '../auth/tokens';
import type { AutofillRuns } from '../mastra/autofill';
import { makeUnlimited } from '../test-billing';
import { CONSENTED } from '../test-consent';
import {
  apiSignature,
  cancelSubscription,
  checkoutForm,
  formSignature,
  fromPayFast,
  parseNotification,
  type PayFastConfig,
  phpUrlencode,
  validSignature,
} from './payfast';
import { subscriptionCanceller } from './routes';

// PayFast's published sandbox merchant (developers.payfast.co.za/docs, "Testing and tools").
const SANDBOX: PayFastConfig = {
  merchantId: '10000100',
  merchantKey: '46f0cd694581a',
  passphrase: 'jt7NOE43FZPn',
  sandbox: true,
};

describe('PayFast signatures', () => {
  // The expected values come from PHP's urlencode and md5, which PayFast's own examples use.
  it('encodes as PHP’s urlencode does', () => {
    expect(phpUrlencode("a b~!*()'é/:?&=+")).toBe('a+b%7E%21%2A%28%29%27%C3%A9%2F%3A%3F%26%3D%2B');
  });

  it('signs a checkout in field order, with the passphrase last', () => {
    expect(
      formSignature(
        [
          ['merchant_id', '10000100'],
          ['merchant_key', '46f0cd694581a'],
          ['return_url', 'https://api.example.co.za/billing/done'],
          ['cancel_url', ''],
          ['amount', '39.00'],
          ['item_name', 'Job Crawler Unlimited'],
        ],
        SANDBOX.passphrase,
      ),
    ).toBe('354909c054e8fc6d23d98f6cff0365da');
  });

  it('signs an API call with its variables sorted by name', () => {
    expect(
      apiSignature(
        { version: 'v1', 'merchant-id': '10000100', timestamp: '2026-11-09T06:00:00+00:00' },
        'jt7NOE43FZPn',
      ),
    ).toBe('aaa6e0a14d0fb2a58b9ab4f2e262c9e1');
  });

  it('asks for a monthly subscription until cancelled, at the sandbox', () => {
    const form = checkoutForm(SANDBOX, {
      paymentId: 'p1',
      amount: 39,
      itemName: 'Job Crawler Unlimited',
      returnUrl: 'https://a/done',
      cancelUrl: 'https://a/cancelled',
      notifyUrl: 'https://a/notify',
    });
    expect(form.action).toBe('https://sandbox.payfast.co.za/eng/process');
    const fields = Object.fromEntries(form.fields);
    expect(fields).toMatchObject({
      m_payment_id: 'p1',
      amount: '39.00',
      subscription_type: '1',
      recurring_amount: '39.00',
      frequency: '3',
      cycles: '0',
    });
    expect(form.fields.at(-1)![0]).toBe('signature');
  });

  it('checks a notification’s signature over the fields as sent, and its source', () => {
    const body = notification({ m_payment_id: 'p1', amount_gross: '39.00', item_name: 'Job Crawler Unlimited' });
    expect(validSignature(parseNotification(body), SANDBOX.passphrase)).toBe(true);
    expect(validSignature(parseNotification(body.replace('39.00', '3.00')), SANDBOX.passphrase)).toBe(false);
    expect(validSignature(parseNotification(body), 'another')).toBe(false);
    expect(fromPayFast('197.97.145.150')).toBe(true);
    expect(fromPayFast('::ffff:41.74.179.200')).toBe(true);
    expect(fromPayFast('144.126.193.139')).toBe(true);
    expect(fromPayFast('197.97.145.160')).toBe(false);
    expect(fromPayFast('127.0.0.1')).toBe(false);
    expect(fromPayFast(undefined)).toBe(false);
  });

  it('cancels through the API, signed, at the sandbox', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: URL, init: RequestInit) => {
      calls.push({ url: url.toString(), init });
      return new Response('{"code":200}', { status: 200 });
    }) as unknown as typeof fetch;
    await cancelSubscription(SANDBOX, 'tok-1', { fetchImpl, now: new Date('2026-11-09T06:00:00Z') });
    expect(calls[0]!.url).toBe('https://api.payfast.co.za/subscriptions/tok-1/cancel?testing=true');
    expect(calls[0]!.init.method).toBe('PUT');
    expect(calls[0]!.init.headers).toMatchObject({
      'merchant-id': '10000100',
      version: 'v1',
      timestamp: '2026-11-09T06:00:00+00:00',
      signature: 'aaa6e0a14d0fb2a58b9ab4f2e262c9e1',
    });
    const failing = (async () => new Response('nope', { status: 401 })) as unknown as typeof fetch;
    await expect(cancelSubscription(SANDBOX, 'tok-1', { fetchImpl: failing })).rejects.toThrow('HTTP 401');
  });
});

/** A notification as PayFast would post it: its fields in order, signed. */
function notification(values: Record<string, string>, passphrase = SANDBOX.passphrase): string {
  const fields: [string, string][] = Object.entries({
    pf_payment_id: '1089250',
    payment_status: 'COMPLETE',
    merchant_id: SANDBOX.merchantId,
    token: 'dc0521d3-55fe-269b-fa00-b647310d760f',
    ...values,
  });
  const body = fields.map(([k, v]) => `${k}=${phpUrlencode(v)}`).join('&');
  const signature = formSignature(fields, passphrase);
  // Blank fields are signed too when PayFast sends them; formSignature drops them, so the test sends none.
  return `${body}&signature=${signature}`;
}

const SECRET = 'billing-test-secret-0123456789abcdef';
const PUBLIC_URL = 'http://api.test';
const available = await postgresAvailable();

describe.skipIf(!available)('the paid plan (Postgres)', () => {
  let testDb: TestDatabase;
  let database: Database;
  let server: Server;
  let base: string;
  let fromPayFastNow = true;
  let confirmed = true;
  let cancelFails = false;
  const cancelled: string[] = [];
  let time = new Date('2026-11-09T06:00:00Z');

  beforeAll(async () => {
    testDb = await createTestDatabase();
    database = createDatabase(testDb.url, { max: 3 });
    const billing = {
      db: database.db,
      publicUrl: PUBLIC_URL,
      payfast: SANDBOX,
      confirm: async () => confirmed,
      isPayFast: () => fromPayFastNow,
      cancel: async (token: string) => {
        if (cancelFails) throw new Error('PayFast is down');
        cancelled.push(token);
      },
      now: () => time,
    };
    const app = createApp({
      logger: pino({ level: 'silent' }),
      version: 'test',
      checkDb: () => ping(database.db),
      auth: { db: database.db, publicUrl: PUBLIC_URL, jwtSecret: SECRET, extensionIds: ['a'.repeat(32)] },
      profiles: { db: database.db, storage: undefined as never, sendJob: async () => null },
      jobs: { db: database.db, sendJob: async () => null },
      autofill: {
        db: database.db,
        runs: { start: async () => ({ fills: [], questions: [] }) } as unknown as AutofillRuns,
      },
      coverLetters: {
        db: database.db,
        storage: { get: async () => null, put: async () => {} } as never,
        write: async () => ({ ok: true, text: 'Dear Hiring Manager' }),
      },
      settings: { db: database.db, cancelSubscription: subscriptionCanceller(billing) },
      billing,
    });
    await new Promise<void>((resolve) => (server = app.listen(0, () => resolve())));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server?.close();
    await database?.close();
    await testDb?.drop();
  });

  beforeEach(() => {
    fromPayFastNow = true;
    confirmed = true;
    cancelFails = false;
    time = new Date();
  });

  async function signIn() {
    const [user] = await database.db
      .insert(schema.users)
      .values({ email: `${crypto.randomUUID()}@example.com`, ...CONSENTED })
      .returning();
    const [profile] = await database.db
      .insert(schema.profiles)
      .values({ userId: user!.id, name: 'Finance', isActive: true, data: EMPTY_PROFILE_DATA })
      .returning();
    const token = await new AccessTokens(SECRET, PUBLIC_URL).sign({ userId: user!.id, sessionId: crypto.randomUUID() });
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return { userId: user!.id, profileId: profile!.id, call };
  }

  const billingOf = async (call: (m: string, p: string) => Promise<Response>) =>
    Billing.parse(await (await call('GET', '/billing')).json());

  async function job() {
    const [row] = await database.db
      .insert(schema.jobs)
      .values({
        source: 'greenhouse',
        externalId: crypto.randomUUID(),
        dedupeKey: crypto.randomUUID(),
        url: 'https://example.com/job',
        applyUrl: 'https://example.com/apply',
        remote: false,
        lastSeenAt: new Date(),
        title: 'Bookkeeper',
        company: 'Protea',
        location: 'Cape Town',
        description: 'Books.',
      })
      .returning();
    return row!.id;
  }

  const notify = (body: string) =>
    fetch(`${base}/billing/payfast/notify`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });

  it('holds the free plan to its daily autofills, cover letters and searches, and counts them', async () => {
    const { call, profileId } = await signIn();
    for (let i = 0; i < FREE_LIMITS.autofillsPerDay; i++) {
      expect((await call('POST', `/profiles/${profileId}/autofill`, { jobId: null, fields: [] })).status).toBe(200);
    }
    const over = await call('POST', `/profiles/${profileId}/autofill`, { jobId: null, fields: [] });
    expect(over.status).toBe(402);
    const error = ErrorResponse.parse(await over.json()).error;
    expect(error.code).toBe('plan_limit');
    expect(error.message).toContain('Upgrade to Unlimited in Settings');

    const jobId = await job();
    for (let i = 0; i < FREE_LIMITS.coverLettersPerDay; i++) {
      expect((await call('POST', `/profiles/${profileId}/cover-letter`, { jobId, fresh: true })).status).toBe(200);
    }
    expect((await call('POST', `/profiles/${profileId}/cover-letter`, { jobId, fresh: true })).status).toBe(402);

    expect((await call('POST', `/profiles/${profileId}/jobs/rank`)).status).toBe(202);
    expect((await call('POST', `/profiles/${profileId}/jobs/rank`)).status).toBe(402);

    expect(await billingOf(call)).toEqual({
      plan: 'free',
      paidUntil: null,
      cancelled: false,
      today: { autofills: 5, coverLetters: 3, searches: 1 },
    });
  });

  it('lets the unlimited plan past every daily limit', async () => {
    const { call, profileId, userId } = await signIn();
    await makeUnlimited(database.db, userId);
    for (let i = 0; i < FREE_LIMITS.autofillsPerDay + 2; i++) {
      expect((await call('POST', `/profiles/${profileId}/autofill`, { jobId: null, fields: [] })).status).toBe(200);
    }
    expect((await call('POST', `/profiles/${profileId}/jobs/rank`)).status).toBe(202);
    expect((await call('POST', `/profiles/${profileId}/jobs/rank`)).status).toBe(202);
    expect((await billingOf(call)).today.autofills).toBe(7);
  });

  it('upgrades through PayFast: checkout page, then the first payment’s notification', async () => {
    const { call, userId } = await signIn();
    const res = await call('POST', '/billing/checkout');
    expect(res.status).toBe(201);
    const { url } = Checkout.parse(await res.json());
    const paymentId = url.split('/').at(-1)!;
    expect(url).toBe(`${PUBLIC_URL}/billing/checkout/${paymentId}`);

    // The tab the panel opens: no token, a form to PayFast, which the page's own CSP allows.
    const pageRes = await fetch(`${base}/billing/checkout/${paymentId}`);
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get('content-security-policy')).toContain('form-action https://sandbox.payfast.co.za');
    const html = await pageRes.text();
    expect(html).toContain('action="https://sandbox.payfast.co.za/eng/process"');
    expect(html).toContain(`name="m_payment_id" value="${paymentId}"`);
    expect(html).toContain('R39 a month');
    expect((await fetch(`${base}/billing/checkout/${crypto.randomUUID()}`)).status).toBe(404);

    // Every check has to pass.
    const paid = notification({ m_payment_id: paymentId, amount_gross: '39.00' });
    fromPayFastNow = false;
    expect((await notify(paid)).status).toBe(400);
    fromPayFastNow = true;
    confirmed = false;
    expect((await notify(paid)).status).toBe(400);
    confirmed = true;
    expect((await notify(notification({ m_payment_id: paymentId, amount_gross: '1.00' }))).status).toBe(400);
    expect((await notify(notification({ m_payment_id: paymentId, amount_gross: '39.00' }, 'wrong'))).status).toBe(400);
    expect((await billingOf(call)).plan).toBe('free');

    time = new Date('2026-11-09T06:00:00Z');
    expect((await notify(paid)).status).toBe(200);
    // PayFast sends it again until it gets a 200: the same payment counts once.
    time = new Date('2026-11-20T06:00:00Z');
    expect((await notify(paid)).status).toBe(200);
    time = new Date();
    const [row] = await database.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.userId, userId));
    expect(row).toMatchObject({ status: 'active', token: 'dc0521d3-55fe-269b-fa00-b647310d760f' });
    expect(row!.paidUntil!.toISOString()).toBe('2026-12-09T06:00:00.000Z');
    // A paid link isn't a checkout any more.
    expect((await fetch(`${base}/billing/checkout/${paymentId}`)).status).toBe(404);
  });

  it('keeps paid time after cancelling, through the panel or PayFast, then goes back to free', async () => {
    const { call, userId } = await signIn();
    const { url } = Checkout.parse(await (await call('POST', '/billing/checkout')).json());
    const paymentId = url.split('/').at(-1)!;
    await notify(notification({ m_payment_id: paymentId, amount_gross: '39.00', pf_payment_id: '2001' }));
    const before = await billingOf(call);
    expect(before).toMatchObject({ plan: 'unlimited', cancelled: false });
    expect((await call('POST', '/billing/checkout')).status).toBe(409);

    const after = Billing.parse(await (await call('POST', '/billing/cancel')).json());
    expect(after).toMatchObject({ plan: 'unlimited', cancelled: true, paidUntil: before.paidUntil });
    expect(cancelled).toContain('dc0521d3-55fe-269b-fa00-b647310d760f');
    // PayFast's own cancellation notice changes nothing more.
    expect((await notify(notification({ m_payment_id: paymentId, payment_status: 'CANCELLED' }))).status).toBe(200);

    // Past the paid month and its grace: free again.
    await database.db
      .update(schema.subscriptions)
      .set({ paidUntil: new Date(Date.now() - 4 * 86_400_000) })
      .where(eq(schema.subscriptions.userId, userId));
    expect((await billingOf(call)).plan).toBe('free');
  });

  it('stops the payments before Delete my data deletes anything, and keeps everything if it can’t', async () => {
    const { call, userId } = await signIn();
    await makeUnlimited(database.db, userId);
    cancelFails = true;
    const refused = await call('DELETE', '/me');
    expect(refused.status).toBe(503);
    expect(ErrorResponse.parse(await refused.json()).error.message).toContain('Nothing was deleted');
    expect(await database.db.select().from(schema.users).where(eq(schema.users.id, userId))).toHaveLength(1);
    cancelFails = false;
    const before = cancelled.length;
    expect((await call('DELETE', '/me')).status).toBe(204);
    expect(cancelled).toHaveLength(before + 1);
    expect(
      await database.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.userId, userId)),
    ).toEqual([]);
  });
});
