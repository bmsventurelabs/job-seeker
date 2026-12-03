// The unlimited plan through PayFast. The panel asks for a checkout; the person pays on PayFast's pages, opened in a
// tab; PayFast's notifications (ITNs) move the plan on each month, or mark it cancelled.
import { type Billing, type Checkout, UNLIMITED_PRICE_ZAR } from '@job-crawler/contracts';
import { southAfricanDay } from '@job-crawler/core';
import { type Db, isUnlimited, schema, usageToday } from '@job-crawler/db';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import express, { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors';
import {
  cancelSubscription,
  checkoutForm,
  confirmWithPayFast,
  fromPayFast,
  parseNotification,
  type PayFastConfig,
  validSignature,
} from './payfast';

const { subscriptions } = schema;

export interface BillingDeps {
  db: Db;
  /** The api's address as browsers and PayFast reach it. */
  publicUrl: string;
  /** Without it, upgrading answers 503. */
  payfast?: PayFastConfig;
  /** Tests: stand-ins for what reaches PayFast. */
  confirm?(fields: [string, string][]): Promise<boolean>;
  isPayFast?(address: string | undefined): boolean;
  cancel?(token: string): Promise<void>;
  now?: () => Date;
}

/** A checkout link works for a day: long enough to come back to, not forever. */
const CHECKOUT_TTL_MS = 86_400_000;
const PaymentId = z.uuid();
const unavailable = () => new HttpError(503, 'unavailable', 'Upgrading isn’t available right now.');

function nextMonth(from: Date): Date {
  const next = new Date(from);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A small page of our own, for the tab PayFast is opened in. */
function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · Job Crawler</title>
<style>
:root{color-scheme:light dark}
body{margin:0;font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;background:#f6f6f3;color:#15171c}
@media (prefers-color-scheme:dark){body{background:#15171c;color:#ecedf0}}
main{max-width:440px;margin:15vh auto 0;padding:0 16px}
h1{font-size:22px;margin:0 0 8px}
button{font:inherit;font-weight:600;color:#fff;background:#1f4fd8;border:0;border-radius:8px;padding:12px 18px;cursor:pointer}
</style>
</head>
<body><main><h1>${escape(title)}</h1>${body}</main></body>
</html>`;
}

/** Cancels the person's subscription at PayFast, so no more payments are taken. Delete my data runs it first. */
export function subscriptionCanceller({ db, payfast, cancel }: BillingDeps) {
  const cancelAt = cancel ?? (payfast && ((token: string) => cancelSubscription(payfast, token)));
  return async (userId: string): Promise<void> => {
    const active = await db
      .select({ id: subscriptions.id, token: subscriptions.token })
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, userId), eq(subscriptions.status, 'active'), isNotNull(subscriptions.token)));
    for (const row of active) {
      const refused = new HttpError(
        503,
        'unavailable',
        'Your subscription couldn’t be cancelled with PayFast just now. Nothing was deleted; try again in a minute.',
      );
      if (!cancelAt) throw refused;
      try {
        await cancelAt(row.token!);
      } catch (err) {
        throw Object.assign(refused, { cause: err });
      }
      await db.update(subscriptions).set({ status: 'cancelled' }).where(eq(subscriptions.id, row.id));
    }
  };
}

/** The pages and notifications PayFast reaches. Mounted before sign-in: PayFast and the checkout tab carry no token. */
export function billingPublicRoutes(deps: BillingDeps): Router {
  const { db, publicUrl, payfast, now = () => new Date() } = deps;
  const confirm = deps.confirm ?? (payfast && ((fields: [string, string][]) => confirmWithPayFast(payfast, fields)));
  const isPayFast = deps.isPayFast ?? fromPayFast;
  const router = Router();

  router.get('/billing/checkout/:id', async (req, res) => {
    if (!payfast) throw unavailable();
    const id = PaymentId.safeParse(req.params['id']);
    const [row] = id.success
      ? await db
          .select({ id: subscriptions.id, createdAt: subscriptions.createdAt })
          .from(subscriptions)
          .where(and(eq(subscriptions.id, id.data), eq(subscriptions.status, 'pending')))
      : [];
    if (!row || now().getTime() - row.createdAt.getTime() > CHECKOUT_TTL_MS) {
      res
        .status(404)
        .type('html')
        .send(page('This link has expired', '<p>Start again from Settings in Job Crawler.</p>'));
      return;
    }
    const form = checkoutForm(payfast, {
      paymentId: row.id,
      amount: UNLIMITED_PRICE_ZAR,
      itemName: 'Job Crawler Unlimited',
      returnUrl: `${publicUrl}/billing/done`,
      cancelUrl: `${publicUrl}/billing/cancelled`,
      notifyUrl: `${publicUrl}/billing/payfast/notify`,
    });
    const inputs = form.fields
      .map(([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`)
      .join('');
    // The page posts to PayFast, which helmet's form-action 'self' would stop.
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'unsafe-inline'; form-action ${new URL(form.action).origin}; frame-ancestors 'none'; base-uri 'none'`,
    );
    res.type('html').send(
      page(
        'Job Crawler Unlimited',
        `<p>R${UNLIMITED_PRICE_ZAR} a month, until you cancel: as many profiles, autofills, cover letters and searches as you need.</p>
<p>You pay on PayFast. Job Crawler never sees your card.</p>
<form method="post" action="${escape(form.action)}">${inputs}<button type="submit">Continue to PayFast</button></form>`,
      ),
    );
  });

  router.get('/billing/done', (_req, res) => {
    res
      .type('html')
      .send(page('Thank you', '<p>Your plan changes to unlimited in a minute or two. You can close this tab.</p>'));
  });

  router.get('/billing/cancelled', (_req, res) => {
    res
      .type('html')
      .send(page('No payment was taken', '<p>You’re still on the free plan. You can close this tab.</p>'));
  });

  // PayFast's notification: four checks (signature, source, amount, and PayFast confirming it), then the plan moves on.
  router.post(
    '/billing/payfast/notify',
    express.text({ type: 'application/x-www-form-urlencoded', limit: '16kb' }),
    async (req, res) => {
      if (!payfast || !confirm) throw unavailable();
      const fields = parseNotification(typeof req.body === 'string' ? req.body : '');
      const field = (name: string) => fields.find(([key]) => key === name)?.[1] ?? '';
      const reject = (reason: string) => {
        req.log.warn({ reason, paymentId: field('m_payment_id') }, 'payfast notification rejected');
        res.status(400).end();
      };
      if (!isPayFast(req.ip)) return reject('source');
      if (!validSignature(fields, payfast.passphrase)) return reject('signature');
      if (field('merchant_id') !== payfast.merchantId) return reject('merchant');
      const status = field('payment_status');
      if (status === 'COMPLETE' && Math.abs(Number(field('amount_gross')) - UNLIMITED_PRICE_ZAR) > 0.01) {
        return reject('amount');
      }
      if (!(await confirm(fields))) return reject('not confirmed');

      const id = PaymentId.safeParse(field('m_payment_id'));
      const [row] = id.success ? await db.select().from(subscriptions).where(eq(subscriptions.id, id.data)) : [];
      // A subscription whose account was deleted: nothing to update, and PayFast needn't try again.
      if (!row) {
        req.log.warn({ paymentId: field('m_payment_id') }, 'payfast notification for no subscription');
        res.status(200).end();
        return;
      }
      if (status === 'COMPLETE' && row.lastPaymentId !== field('pf_payment_id')) {
        await db
          .update(subscriptions)
          .set({
            status: row.status === 'cancelled' ? 'cancelled' : 'active',
            token: field('token') || row.token,
            paidUntil: nextMonth(now()),
            lastPaymentId: field('pf_payment_id'),
          })
          .where(eq(subscriptions.id, row.id));
        req.log.info({ subscriptionId: row.id }, 'subscription paid');
      } else if (status === 'CANCELLED') {
        await db.update(subscriptions).set({ status: 'cancelled' }).where(eq(subscriptions.id, row.id));
        req.log.info({ subscriptionId: row.id }, 'subscription cancelled');
      }
      res.status(200).end();
    },
  );

  return router;
}

/** /billing, behind sign-in and consent. */
export function billingRoutes(deps: BillingDeps): Router {
  const { db, publicUrl, payfast, now = () => new Date() } = deps;
  const cancelFor = subscriptionCanceller(deps);
  const router = Router();

  async function billing(userId: string): Promise<Billing> {
    const unlimited = await isUnlimited(db, userId, now());
    const [latest] = unlimited
      ? await db
          .select({ status: subscriptions.status, paidUntil: subscriptions.paidUntil })
          .from(subscriptions)
          .where(and(eq(subscriptions.userId, userId), isNotNull(subscriptions.paidUntil)))
          .orderBy(desc(subscriptions.paidUntil))
          .limit(1)
      : [];
    return {
      plan: unlimited ? 'unlimited' : 'free',
      paidUntil: latest?.paidUntil ? southAfricanDay(latest.paidUntil) : null,
      cancelled: latest?.status === 'cancelled',
      today: await usageToday(db, userId),
    };
  }

  router.get('/billing', async (req, res) => {
    res.json(await billing(req.auth!.userId));
  });

  router.post('/billing/checkout', async (req, res) => {
    const userId = req.auth!.userId;
    if (!payfast) throw unavailable();
    const current = await billing(userId);
    if (current.plan === 'unlimited' && !current.cancelled) {
      throw new HttpError(409, 'conflict', 'You’re already on the unlimited plan.');
    }
    const [row] = await db.insert(subscriptions).values({ userId }).returning({ id: subscriptions.id });
    res.status(201).json({ url: `${publicUrl}/billing/checkout/${row!.id}` } satisfies Checkout);
  });

  router.post('/billing/cancel', async (req, res) => {
    const userId = req.auth!.userId;
    await cancelFor(userId);
    req.log.info('subscription cancelled by the person');
    res.json(await billing(userId));
  });

  return router;
}
