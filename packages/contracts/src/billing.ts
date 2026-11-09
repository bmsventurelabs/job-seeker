// The paid plan (Phase 5): the free plan's limits, the unlimited plan's price, and what the panel shows of both.
// Payment is through PayFast; the api never sees a card.
import { z } from 'zod';

export const PLANS = ['free', 'unlimited'] as const;
export type Plan = (typeof PLANS)[number];

/** The unlimited plan, a month at a time. */
export const UNLIMITED_PRICE_ZAR = 39;

/**
 * The free plan, from the architecture plan: 1 profile, daily ranked jobs, 5 autofills and 3 cover letters a day.
 * "Daily ranked jobs": the morning search, or one asked for, once a day. The unlimited plan has none of these limits,
 * only the daily AI allowance every account has.
 */
export const FREE_LIMITS = { profiles: 1, autofillsPerDay: 5, coverLettersPerDay: 3, searchesPerDay: 1 } as const;

/** GET /billing: the person's plan, and what they've used today (South African time). */
export const Billing = z.object({
  plan: z.enum(PLANS),
  /** The unlimited plan: the day paid-for time runs out. It renews before then unless cancelled. */
  paidUntil: z.iso.date().nullable(),
  /** Cancelled: unlimited until paidUntil, then free. */
  cancelled: z.boolean(),
  today: z.object({
    autofills: z.number().int().nonnegative(),
    coverLetters: z.number().int().nonnegative(),
    searches: z.number().int().nonnegative(),
  }),
});
export type Billing = z.infer<typeof Billing>;

/** POST /billing/checkout: the page that sends the person on to PayFast, opened in a tab. */
export const Checkout = z.object({ url: z.url() });
export type Checkout = z.infer<typeof Checkout>;
