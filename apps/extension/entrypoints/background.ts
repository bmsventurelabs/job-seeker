import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import type { InputOf, Message, Reply, Requests, RequestType } from '@/lib/messages';
import { createSession, SessionError } from '@/lib/session';

export default defineBackground(() => {
  const session = createSession({
    apiUrl: import.meta.env.WXT_API_URL,
    extensionId: browser.runtime.id,
    storage: browser.storage.local,
    launchWebAuthFlow: (url) => browser.identity.launchWebAuthFlow({ url, interactive: true }),
  });

  const handlers: { [T in RequestType]: (input: InputOf<T>) => Promise<Requests[T]> } = {
    'session.get': () => session.get(),
    'session.signIn': () => session.signIn(),
    'session.signOut': () => session.signOut().then(() => null),
    'mastra.ping': () => session.pingMastra(),
    'profiles.list': () => session.profiles(),
    'profiles.get': (input) => session.getProfile(input),
    'profiles.create': (input) => session.createProfile(input),
    'profiles.update': (input) => session.updateProfile(input),
    'profiles.activate': (input) => session.activateProfile(input),
    'profiles.delete': (input) => session.deleteProfile(input).then(() => null),
    'profiles.cvUploadUrl': (input) => session.cvUploadUrl(input),
    'profiles.cvUploaded': (input) => session.cvUploaded(input),
    'profiles.cvText': (input) => session.cvText(input),
    'jobs.list': (input) => session.listJobs(input),
    'jobs.get': (input) => session.getJob(input),
    'jobs.setFeedback': (input) => session.setJobFeedback(input).then(() => null),
  };

  // The toolbar icon opens the side panel.
  void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

  browser.runtime.onMessage.addListener((message: Message, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id || !(message?.type in handlers)) return false;
    const handler = handlers[message.type] as (input: unknown) => Promise<unknown>;
    handler(message.input).then(
      (data): void => sendResponse({ ok: true, data } satisfies Reply<unknown>),
      (err: unknown): void =>
        sendResponse({
          ok: false,
          code: err instanceof SessionError ? err.code : 'failed',
          message: err instanceof SessionError ? err.message : 'Something went wrong. Try again.',
        } satisfies Reply<unknown>),
    );
    return true;
  });
});
