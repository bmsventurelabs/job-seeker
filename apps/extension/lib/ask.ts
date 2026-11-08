import { browser } from 'wxt/browser';
import type { InputOf, Reply, Requests, RequestType } from './messages';

/** Ask the service worker. Never rejects: a failure is a Reply too. */
export async function ask<T extends RequestType>(
  type: T,
  ...args: InputOf<T> extends undefined ? [] : [InputOf<T>]
): Promise<Reply<Requests[T]>> {
  try {
    return (await browser.runtime.sendMessage({ type, input: args[0] })) as Reply<Requests[T]>;
  } catch {
    return { ok: false, code: 'failed', message: 'Something went wrong. Try again.' };
  }
}
