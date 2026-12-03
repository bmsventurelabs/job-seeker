// The content script: injected into a job page's frames only when the person presses Autofill (no `matches`, so it
// adds no host permission). It reads the form's fields and fills them when the service worker asks, and never submits.
// On a form shown one page at a time (Workday), it says when the page moves on, and nothing more.
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { fill } from '@/adapters/dom';
import { embeddedBuilder, findAdapter, pagedAdapter } from '@/adapters/index';
import type { ScannedField } from '@/adapters/types';
import type { FillReport, PageChanged, PageRequest, PageScan } from '@/lib/page';

/** How long the page must stay still before a new page counts: Workday draws one in several passes. */
const SETTLE_MS = 600;

export default defineContentScript({
  registration: 'runtime',
  noScriptStartedPostMessage: true,

  main(ctx) {
    // The last scan's fields, so a fill finds the same controls.
    let scanned = new Map<string, ScannedField>();

    async function scan(): Promise<PageScan> {
      const adapter = findAdapter();
      if (!adapter) return { form: false, embedded: embeddedBuilder() };
      const fields = await adapter.scan();
      scanned = new Map(fields.map((field) => [field.id, field]));
      // The control stays here: the service worker needs only what the field is.
      return { form: true, builder: adapter.builder, fields: fields.map(({ control: _, ...field }) => field) };
    }

    async function fillAll(request: Extract<PageRequest, { type: 'jobcrawler.fill' }>): Promise<FillReport> {
      const report: FillReport = {};
      // Files first: an upload can draw the form again (SuccessFactors), dropping what was typed before it.
      for (const file of request.files) {
        const field = scanned.get(file.fieldId);
        report[file.fieldId] = field ? await fill(field.control, '', file).catch(() => false) : false;
      }
      // One at a time: an open dropdown would swallow the next field's clicks.
      for (const { fieldId, value } of request.values) {
        const field = scanned.get(fieldId);
        report[fieldId] = field
          ? await fill(field.control, field.format ? field.format(value) : value).catch(() => false)
          : false;
      }
      return report;
    }

    const listener = (message: PageRequest, sender: { id?: string }, sendResponse: (reply: unknown) => void) => {
      if (sender.id !== browser.runtime.id) return false;
      if (message?.type === 'jobcrawler.scan') void scan().then(sendResponse, () => sendResponse(null));
      else if (message?.type === 'jobcrawler.fill') void fillAll(message).then(sendResponse, () => sendResponse(null));
      else return false;
      return true;
    };
    browser.runtime.onMessage.addListener(listener);
    // Injected again on "Scan again": the new copy takes over.
    ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(listener));

    const paged = pagedAdapter();
    if (paged?.step) {
      const step = () => paged.step!();
      let last = step();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const observer = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const now = step();
          if (now === last) return;
          last = now;
          if (now)
            void browser.runtime.sendMessage({ type: 'jobcrawler.page-changed' } satisfies PageChanged).catch(() => {});
        }, SETTLE_MS);
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      ctx.onInvalidated(() => {
        observer.disconnect();
        clearTimeout(timer);
      });
    }
  },
});
