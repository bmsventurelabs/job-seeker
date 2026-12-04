// Autofill, run by the service worker for the side panel: inject the content script, find the frame with the form, fill
// what the profile knows and attach the CV, then send the rest to the api's autofill workflow and fill its answers.
// The panel keeps the view between steps; the service worker can stop at any moment, so nothing is kept here.
import {
  type AutofillStep,
  type CvFileResponse,
  type FormBuilder,
  type FormField,
  fitGuide,
  HANDS_OFF_KINDS,
  type PageGuide,
  type PageOutline,
  PASTED_CV_FILE_NAME,
  type Profile,
} from '@job-crawler/contracts';
import { cleanLabel, profileValue } from '@job-crawler/core';
import type { ActReport, FileValue, FillReport, FillValue, PageField, PageRequest, PageScan } from './page';
import { localGuide, scrubOutline } from './page-guide';

// filled: from the profile, a saved answer or the person. ai: the form-filler's draft, to review.
// needs_you: a required question still to answer. left: the person's to fill on the page.
export type RowStatus = 'filled' | 'ai' | 'needs_you' | 'left';

export interface AutofillRow {
  fieldId: string;
  label: string;
  status: RowStatus;
  /** The attached file's name, on the CV row; "Cover letter" once one is in. */
  note: string | null;
  /** A field for the cover letter: typed in, or attached as a file. */
  cover: 'text' | 'file' | null;
  /** The question as the workflow was asked it; null for fields it never saw (the profile's, files, the cover letter). */
  field: FormField | null;
  /** What went into the field from the workflow: the AI's draft, a saved answer or the person's. */
  value: string | null;
}

/** An open question the person can answer, or edit the answer to, in the panel: a text field the workflow was asked. */
export const editable = (row: AutofillRow): boolean =>
  !!row.field &&
  (row.field.kind === 'text' || row.field.kind === 'textarea') &&
  !row.cover &&
  row.status !== 'needs_you';

export interface FormView {
  status: 'form';
  tabId: number;
  frameId: number;
  builder: FormBuilder;
  profileId: string;
  /** The workflow run asking the questions; null when there was nothing to ask it. */
  runId: string | null;
  rows: AutofillRow[];
  question: FormField | null;
  /** What the page guide made of the page, when it was asked: a pop-up over the form, or a form no adapter knows. */
  guide: PageGuide | null;
}

export interface NoFormView {
  status: 'no_form';
  tabId: number;
  frameId: number;
  /** The origin of a form builder's frame the extension may not read yet. */
  embedded: string | null;
  /** What this page is instead, and the way on. */
  guide: PageGuide | null;
}

export type AutofillView =
  | FormView
  | NoFormView
  /** The extension may not read this page. */
  | { status: 'no_access' };

export interface AutofillDeps {
  waitForLoad(tabId: number): Promise<void>;
  /** Injects the content script into every frame it may read → their ids. Throws when it may read none. */
  inject(tabId: number): Promise<number[]>;
  ask<T>(tabId: number, frameId: number, request: PageRequest): Promise<T>;
  getProfile(profileId: string): Promise<Profile>;
  cvFile(profileId: string): Promise<CvFileResponse>;
  fetchBytes(url: string): Promise<ArrayBuffer>;
  startAutofill(input: { profileId: string; jobId: string | null; fields: FormField[] }): Promise<AutofillStep>;
  answerAutofill(input: { runId: string; answer: string; save: boolean }): Promise<AutofillStep>;
  saveAnswer(input: { profileId: string; question: string; answer: string }): Promise<void>;
  saveCoverLetter(input: { profileId: string; jobId: string; text: string }): Promise<void>;
  /** The page guide's reading of an outline, from the api. */
  guide(outline: PageOutline): Promise<PageGuide>;
  /** Opens a link the page meant for a new tab, next to the one it was on → the new tab's id. */
  openTab(url: string, openerTabId: number): Promise<number>;
  sleep(ms: number): Promise<void>;
}

/** Forms are drawn by scripts after the page loads: looked for this many times, this far apart. */
const SCAN_TRIES = 5;
const SCAN_GAP_MS = 800;

const textToBase64 = (text: string) => bytesToBase64(new TextEncoder().encode(text).buffer as ArrayBuffer);

export function bytesToBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
}

const toFormField = ({ id, label, kind, required, options }: PageField): FormField => ({
  id,
  label,
  kind,
  required,
  options,
});

export function createAutofill(deps: AutofillDeps) {
  /** Fills the step's answers that aren't on the page yet, and updates the rows. */
  async function applyStep(view: FormView, step: AutofillStep): Promise<FormView> {
    const rows = new Map(view.rows.map((row) => [row.fieldId, { ...row }]));
    const fresh = step.answers.filter((a) => rows.get(a.fieldId)?.status === 'needs_you');
    const report = fresh.length
      ? await deps.ask<FillReport | null>(view.tabId, view.frameId, {
          type: 'jobcrawler.fill',
          values: fresh.map(({ fieldId, value }): FillValue => ({ fieldId, value })),
          files: [],
        })
      : {};
    for (const answer of fresh) {
      const row = rows.get(answer.fieldId)!;
      row.status = report?.[answer.fieldId] ? (answer.source === 'ai' ? 'ai' : 'filled') : 'left';
      if (report?.[answer.fieldId]) row.value = answer.value;
    }
    for (const fieldId of step.left) {
      const row = rows.get(fieldId);
      if (row?.status === 'needs_you') row.status = 'left';
    }
    return { ...view, runId: step.runId, rows: [...rows.values()], question: step.question };
  }

  /** The frame with the form, looking again while the page draws it. */
  async function findForm(tabId: number, frames: number[]) {
    let embedded: string | null = null;
    let empty: { frameId: number; scan: Extract<PageScan, { form: true }> } | null = null;
    for (let attempt = 0; attempt < SCAN_TRIES; attempt++) {
      if (attempt) await deps.sleep(SCAN_GAP_MS);
      const scans = await Promise.all(
        frames.map((frameId) =>
          deps
            .ask<PageScan | null>(tabId, frameId, { type: 'jobcrawler.scan' })
            .then((scan) => ({ frameId, scan }))
            .catch(() => ({ frameId, scan: null })),
        ),
      );
      let best: { frameId: number; scan: Extract<PageScan, { form: true }> } | null = null;
      for (const { frameId, scan } of scans) {
        if (scan?.form && scan.fields.length > (best?.scan.fields.length ?? 0)) best = { frameId, scan };
        else if (scan?.form) empty ??= { frameId, scan };
        else if (scan && !scan.form) embedded ??= scan.embedded;
      }
      if (best) return { found: best } as const;
    }
    // A form page with nothing to fill (Workday's Review): found, once it has had time to draw its fields.
    return empty ? ({ found: empty } as const) : ({ found: null, embedded } as const);
  }

  /**
   * The page guide's reading of the page in this frame: the api's, from an outline without the person's details in it,
   * or the page's own signs when the api can't say. Null when the page won't give an outline.
   */
  async function readPage(tabId: number, frameId: number, profile: Profile) {
    const outline = await deps
      .ask<PageOutline | null>(tabId, frameId, { type: 'jobcrawler.outline' })
      .catch(() => null);
    if (!outline) return null;
    const { fullName, email, phone } = profile.data.basics;
    try {
      return { guide: fitGuide(await deps.guide(scrubOutline(outline, [fullName, email, phone])), outline), ai: true };
    } catch {
      return { guide: localGuide(outline), ai: false };
    }
  }

  /** Fills a form found on the page: the profile's values and the CV, then the workflow's answers to the rest. */
  async function fillForm(
    { tabId, frameId, profileId, jobId }: { tabId: number; frameId: number; profileId: string; jobId: string | null },
    scan: Extract<PageScan, { form: true }>,
    profile: Profile,
    guide: PageGuide | null,
  ): Promise<FormView> {
    const rows: AutofillRow[] = scan.fields.map((field) => ({
      fieldId: field.id,
      label: cleanLabel(field.label),
      status: 'needs_you',
      note: null,
      cover: field.plan === 'cover' ? (field.kind === 'file' ? 'file' : 'text') : null,
      field: null,
      value: null,
    }));
    const row = (fieldId: string) => rows.find((r) => r.fieldId === fieldId)!;
    const values: FillValue[] = [];
    const questions: PageField[] = [];
    let cv: FileValue | null = null;

    for (const field of scan.fields) {
      if (field.plan === 'left' || field.plan === 'cover') row(field.id).status = 'left';
      else if (field.plan === 'done') row(field.id).status = 'filled';
      else if (field.plan === 'question') questions.push(field);
      else if (field.plan === 'profile') {
        const value = field.key && profileValue(field.key, profile.data);
        if (value) values.push({ fieldId: field.id, value });
        // What the profile lacks is the workflow's to ask, like any question.
        else questions.push(field);
      } else if (field.plan === 'cv') {
        if (cv || !profile.cvFileName || profile.cvFileName === PASTED_CV_FILE_NAME) {
          row(field.id).status = 'left';
          continue;
        }
        try {
          const file = await deps.cvFile(profileId);
          cv = { fieldId: field.id, name: file.fileName, base64: bytesToBase64(await deps.fetchBytes(file.url)) };
        } catch {
          row(field.id).status = 'left';
        }
      }
    }

    const report =
      values.length || cv
        ? ((await deps.ask<FillReport | null>(tabId, frameId, {
            type: 'jobcrawler.fill',
            values,
            files: cv ? [cv] : [],
          })) ?? {})
        : {};
    for (const { fieldId } of values) row(fieldId).status = report[fieldId] ? 'filled' : 'left';
    if (cv) {
      const cvRow = row(cv.fieldId);
      cvRow.status = report[cv.fieldId] ? 'filled' : 'left';
      if (report[cv.fieldId]) cvRow.note = cv.name;
    }

    const view: FormView = {
      status: 'form',
      tabId,
      frameId,
      builder: scan.builder,
      profileId,
      runId: null,
      rows,
      question: null,
      guide,
    };
    for (const field of questions) row(field.id).field = toFormField(field);
    if (questions.length === 0) return view;
    return applyStep(view, await deps.startAutofill({ profileId, jobId, fields: questions.map(toFormField) }));
  }

  return {
    async start({
      tabId,
      profileId,
      jobId,
    }: {
      tabId: number;
      profileId: string;
      jobId: string | null;
    }): Promise<AutofillView> {
      await deps.waitForLoad(tabId);
      let frames: number[];
      try {
        frames = await deps.inject(tabId);
      } catch {
        return { status: 'no_access' };
      }
      const result = await findForm(tabId, frames);
      const found = result.found;
      const at = { tabId, profileId, jobId };
      const profile = await deps.getProfile(profileId);
      // A form builder's adapter knows its form: the guide is asked only about a pop-up in front of it.
      if (found && found.scan.builder !== 'generic') {
        const read = found.scan.dialog ? await readPage(tabId, found.frameId, profile) : null;
        return fillForm({ ...at, frameId: found.frameId }, found.scan, profile, read?.guide ?? null);
      }

      const frameId = found?.frameId ?? (frames.includes(0) ? 0 : (frames[0] ?? 0));
      const read = await readPage(tabId, frameId, profile);
      const noForm: NoFormView = {
        status: 'no_form',
        tabId,
        frameId,
        embedded: result.found ? null : result.embedded,
        guide: read?.guide ?? null,
      };
      if (!read) return found ? fillForm({ ...at, frameId }, found.scan, profile, null) : noForm;
      const { guide, ai } = read;
      // Signing in, making an account, a test: the person's own, whatever fields the page has.
      if (HANDS_OFF_KINDS.includes(guide.kind)) return noForm;
      // The guide's reading of the fields, when the api gave one; the generic adapter's own, when it found a form.
      if (ai && guide.fields.some((field) => field.use !== 'left')) {
        const scan = await deps
          .ask<PageScan | null>(tabId, frameId, { type: 'jobcrawler.scan', guide: guide.fields })
          .catch(() => null);
        if (scan?.form && scan.fields.length) return fillForm({ ...at, frameId }, scan, profile, guide);
      }
      return found ? fillForm({ ...at, frameId }, found.scan, profile, guide) : noForm;
    },

    /**
     * Presses the button or link the person chose from the guide. A link meant for a new tab opens in one → the tab the
     * flow is on now. `done` false: it isn't on the page any more.
     */
    async act({ tabId, frameId, ref }: { tabId: number; frameId: number; ref: string }) {
      const report = await deps
        .ask<ActReport | null>(tabId, frameId, { type: 'jobcrawler.act', ref })
        .catch(() => null);
      if (!report?.done) return { tabId, done: false };
      return { tabId: report.open ? await deps.openTab(report.open, tabId) : tabId, done: true };
    },

    async answer({ view, answer, save }: { view: FormView; answer: string; save: boolean }): Promise<FormView> {
      if (!view.runId) return view;
      return applyStep(view, await deps.answerAutofill({ runId: view.runId, answer, save }));
    },

    /**
     * Puts the person's answer to an open question in its field, in place of whatever was there, and keeps it in the
     * profile's saved answers when they ask. The field is left for them when the page won't take it.
     */
    async put({
      view,
      fieldId,
      value,
      save,
    }: {
      view: FormView;
      fieldId: string;
      value: string;
      save: boolean;
    }): Promise<FormView> {
      const rows = view.rows.map((row) => ({ ...row }));
      const row = rows.find((r) => r.fieldId === fieldId);
      if (!row || !editable(row)) return view;
      const report =
        (await deps.ask<FillReport | null>(view.tabId, view.frameId, {
          type: 'jobcrawler.fill',
          values: [{ fieldId, value }],
          files: [],
        })) ?? {};
      if (save) await deps.saveAnswer({ profileId: view.profileId, question: row.label, answer: value });
      row.status = report[fieldId] ? 'filled' : 'left';
      row.value = report[fieldId] ? value : null;
      return { ...view, rows };
    },

    /** Keeps the letter as the person left it, and puts it in every cover letter field: typed, or as a text file. */
    async cover({ view, jobId, text }: { view: FormView; jobId: string; text: string }): Promise<FormView> {
      await deps.saveCoverLetter({ profileId: view.profileId, jobId, text });
      const rows = view.rows.map((row) => ({ ...row }));
      const targets = rows.filter((row) => row.cover);
      if (!targets.length) return view;
      const name = (await deps.getProfile(view.profileId)).data.basics.fullName?.trim();
      const file = { name: `${name ? `${name} ` : ''}Cover letter.txt`, base64: textToBase64(text) };
      const report =
        (await deps.ask<FillReport | null>(view.tabId, view.frameId, {
          type: 'jobcrawler.fill',
          values: targets.filter((row) => row.cover === 'text').map((row) => ({ fieldId: row.fieldId, value: text })),
          files: targets.filter((row) => row.cover === 'file').map((row) => ({ fieldId: row.fieldId, ...file })),
        })) ?? {};
      for (const row of targets) {
        row.status = report[row.fieldId] ? 'filled' : 'left';
        row.note = report[row.fieldId] ? 'Cover letter' : null;
      }
      return { ...view, rows };
    },
  };
}

/** "14 / 18 fields": what is on the page out of everything the form has. */
export function progress(rows: AutofillRow[]): { done: number; total: number } {
  return { done: rows.filter((row) => row.status === 'filled' || row.status === 'ai').length, total: rows.length };
}
