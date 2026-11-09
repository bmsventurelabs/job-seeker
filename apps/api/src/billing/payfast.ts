// PayFast (https://developers.payfast.co.za/docs, read 2026-11-09): the checkout form for a monthly subscription, the
// checks on its notifications (ITNs), and the API call that cancels one. Card details stay on PayFast's pages.
import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

export interface PayFastConfig {
  merchantId: string;
  merchantKey: string;
  /** The "salt passphrase" in PayFast's settings: subscriptions need one. */
  passphrase: string;
  sandbox: boolean;
}

const md5 = (text: string) => createHash('md5').update(text).digest('hex');

/** PHP's urlencode, which PayFast's signatures are built on: spaces as +, and only letters, digits and -_. left as they are. */
export function phpUrlencode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+');
}

/** The checkout's signature: the non-empty fields in the order given, then the passphrase. */
export function formSignature(fields: [string, string][], passphrase: string): string {
  const pairs = fields
    .filter(([, value]) => value !== '')
    .map(([key, value]) => `${key}=${phpUrlencode(value.trim())}`);
  return md5([...pairs, `passphrase=${phpUrlencode(passphrase.trim())}`].join('&'));
}

const host = (config: PayFastConfig) => (config.sandbox ? 'sandbox.payfast.co.za' : 'www.payfast.co.za');

export interface CheckoutInput {
  /** Our subscription row, sent as m_payment_id and returned in every notification. */
  paymentId: string;
  amount: number;
  itemName: string;
  returnUrl: string;
  cancelUrl: string;
  notifyUrl: string;
}

/** The form to post to PayFast for a monthly subscription that runs until cancelled. Fields in PayFast's order. */
export function checkoutForm(
  config: PayFastConfig,
  input: CheckoutInput,
): { action: string; fields: [string, string][] } {
  const amount = input.amount.toFixed(2);
  const fields: [string, string][] = [
    ['merchant_id', config.merchantId],
    ['merchant_key', config.merchantKey],
    ['return_url', input.returnUrl],
    ['cancel_url', input.cancelUrl],
    ['notify_url', input.notifyUrl],
    ['m_payment_id', input.paymentId],
    ['amount', amount],
    ['item_name', input.itemName],
    ['subscription_type', '1'],
    ['recurring_amount', amount],
    ['frequency', '3'], // monthly
    ['cycles', '0'], // until cancelled
  ];
  return {
    action: `https://${host(config)}/eng/process`,
    fields: [...fields, ['signature', formSignature(fields, config.passphrase)]],
  };
}

/** The notification's fields in the order sent: the signature covers them in that order. */
export function parseNotification(body: string): [string, string][] {
  return body
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf('=');
      const decode = (s: string) => decodeURIComponent(s.replace(/\+/g, ' '));
      return at < 0 ? [decode(pair), ''] : [decode(pair.slice(0, at)), decode(pair.slice(at + 1))];
    });
}

/** The fields before the signature, as PayFast signed them (and as the validate call wants them back). */
export function notificationString(fields: [string, string][]): string {
  const end = fields.findIndex(([key]) => key === 'signature');
  return (end < 0 ? fields : fields.slice(0, end)).map(([key, value]) => `${key}=${phpUrlencode(value)}`).join('&');
}

export function validSignature(fields: [string, string][], passphrase: string): boolean {
  const given = fields.find(([key]) => key === 'signature')?.[1];
  return !!given && md5(`${notificationString(fields)}&passphrase=${phpUrlencode(passphrase)}`) === given;
}

// PayFast's servers, from "Ports and IP addresses" in its docs. Notifications come only from these.
const PAYFAST_SERVERS = new BlockList();
PAYFAST_SERVERS.addSubnet('197.97.145.144', 28);
PAYFAST_SERVERS.addSubnet('41.74.179.192', 27);
PAYFAST_SERVERS.addSubnet('102.216.36.0', 28);
PAYFAST_SERVERS.addSubnet('102.216.36.128', 28);
PAYFAST_SERVERS.addAddress('144.126.193.139');

export function fromPayFast(address: string | undefined): boolean {
  const ip = address?.replace(/^::ffff:/, '');
  return !!ip && isIP(ip) === 4 && PAYFAST_SERVERS.check(ip, 'ipv4');
}

/** The fourth check: PayFast confirms it sent this notification. */
export async function confirmWithPayFast(
  config: PayFastConfig,
  fields: [string, string][],
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await fetchImpl(`https://${host(config)}/eng/query/validate`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: notificationString(fields),
  });
  return res.ok && (await res.text()).trim() === 'VALID';
}

/** The API's signature: every header and body variable and the passphrase, sorted by name. */
export function apiSignature(variables: Record<string, string>, passphrase: string): string {
  return md5(
    Object.entries({ ...variables, passphrase })
      .filter(([, value]) => value !== '')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => `${key}=${phpUrlencode(value)}`)
      .join('&'),
  );
}

/** Cancels a subscription: no further payments are taken. */
export async function cancelSubscription(
  config: PayFastConfig,
  token: string,
  { fetchImpl = fetch, now = new Date() }: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<void> {
  const headers = {
    'merchant-id': config.merchantId,
    version: 'v1',
    timestamp: `${now.toISOString().slice(0, 19)}+00:00`,
  };
  const url = new URL(`https://api.payfast.co.za/subscriptions/${encodeURIComponent(token)}/cancel`);
  if (config.sandbox) url.searchParams.set('testing', 'true'); // not part of the signature
  const res = await fetchImpl(url, {
    method: 'PUT',
    headers: { ...headers, signature: apiSignature(headers, config.passphrase) },
  });
  if (!res.ok) throw new Error(`PayFast cancel: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}
