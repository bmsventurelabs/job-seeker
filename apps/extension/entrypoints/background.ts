import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { createAutofill } from '@/lib/autofill';
import type { InputOf, Message, Reply, Requests, RequestType } from '@/lib/messages';
import type { PageRequest } from '@/lib/page';
import { createSession, SessionError } from '@/lib/session';

/** How long a job page may take to load before its form is looked for anyway. */
const LOAD_TIMEOUT_MS = 20_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export default defineBackground(() => {
  const session = createSession({
    apiUrl: import.meta.env.WXT_API_URL,
    extensionId: browser.runtime.id,
    storage: browser.storage.local,
    launchWebAuthFlow: (url) => browser.identity.launchWebAuthFlow({ url, interactive: true }),
  });

  const autofill = createAutofill({
    async waitForLoad(tabId) {
      const end = Date.now() + LOAD_TIMEOUT_MS;
      while ((await browser.tabs.get(tabId)).status !== 'complete' && Date.now() < end) await sleep(250);
    },
    async inject(tabId) {
      const results = await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ['/content-scripts/autofill.js'],
      });
      return results.map((result) => result.frameId);
    },
    ask: <T>(tabId: number, frameId: number, request: PageRequest) =>
      browser.tabs.sendMessage(tabId, request, { frameId }) as Promise<T>,
    getProfile: (profileId) => session.getProfile({ profileId }),
    cvFile: (profileId) => session.cvFile({ profileId }),
    async fetchBytes(url) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`CV download: HTTP ${res.status}`);
      return res.arrayBuffer();
    },
    startAutofill: (input) => session.startAutofill(input),
    answerAutofill: (input) => session.answerAutofill(input),
    saveCoverLetter: (input) => session.saveCoverLetter(input),
    sleep,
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
    'autofill.start': (input) => autofill.start(input),
    'autofill.answer': (input) => autofill.answer(input),
    'coverLetters.write': (input) => session.writeCoverLetter(input),
    'autofill.cover': (input) => autofill.cover(input),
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
