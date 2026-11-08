// The content script: injected into a job page's frames only when the person presses Autofill (no `matches`, so it
// adds no host permission). It reads the form's fields and fills them when the service worker asks; it sends nothing
// on its own, and never submits.
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { fill } from '@/adapters/dom';
import { embeddedBuilder, findAdapter } from '@/adapters/index';
import type { ScannedField } from '@/adapters/types';
import type { FillReport, PageRequest, PageScan } from '@/lib/page';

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

    async function fillAll(request: Extract<PageRequest, { type: 'jobseeker.fill' }>): Promise<FillReport> {
      const report: FillReport = {};
      // One at a time: an open dropdown would swallow the next field's clicks.
      for (const { fieldId, value } of request.values) {
        const field = scanned.get(fieldId);
        report[fieldId] = field ? await fill(field.control, value).catch(() => false) : false;
      }
      if (request.cv) {
        const field = scanned.get(request.cv.fieldId);
        report[request.cv.fieldId] = field ? await fill(field.control, '', request.cv).catch(() => false) : false;
      }
      return report;
    }

    const listener = (message: PageRequest, sender: { id?: string }, sendResponse: (reply: unknown) => void) => {
      if (sender.id !== browser.runtime.id) return false;
      if (message?.type === 'jobseeker.scan') void scan().then(sendResponse, () => sendResponse(null));
      else if (message?.type === 'jobseeker.fill') void fillAll(message).then(sendResponse, () => sendResponse(null));
      else return false;
      return true;
    };
    browser.runtime.onMessage.addListener(listener);
    // Injected again on "Scan again": the new copy takes over.
    ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(listener));
  },
});
