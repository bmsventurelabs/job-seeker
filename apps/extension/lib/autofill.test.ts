import {
  type AutofillStep,
  EMPTY_PROFILE_DATA,
  type PageGuide,
  type PageOutline,
  type Profile,
} from '@job-crawler/contracts';
import { describe, expect, it } from 'vitest';
import {
  type AutofillDeps,
  bytesToBase64,
  createAutofill,
  editable,
  type FormView,
  type NoFormView,
  progress,
} from './autofill';
import type { ActReport, FillReport, PageField, PageRequest, PageScan } from './page';

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';

const profile: Profile = {
  id: PROFILE_ID,
  name: 'Finance',
  isActive: true,
  data: {
    ...EMPTY_PROFILE_DATA,
    basics: { ...EMPTY_PROFILE_DATA.basics, fullName: 'Thandi Nkosi', email: 'thandi@example.com' },
  },
  missing: [],
  cvFileName: 'Thandi CV.pdf',
  parseStatus: 'ready',
  parseError: null,
  embedded: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const field = (over: Partial<PageField> & Pick<PageField, 'id' | 'label' | 'plan'>): PageField => ({
  kind: 'text',
  required: false,
  options: [],
  key: null,
  ...over,
});

const FIELDS: PageField[] = [
  field({ id: 'first_name', label: 'First Name*', plan: 'profile', key: 'firstName', required: true }),
  field({ id: 'email', label: 'Email', plan: 'profile', key: 'email', required: true }),
  field({ id: 'phone', label: 'Phone', plan: 'profile', key: 'phone' }),
  field({ id: 'resume', label: 'Resume/CV', plan: 'cv', kind: 'file', required: true }),
  field({ id: 'q-why', label: 'Why us?', plan: 'question', kind: 'textarea' }),
  field({
    id: 'q-visa',
    label: 'Visa sponsorship?',
    plan: 'question',
    kind: 'select',
    required: true,
    options: ['Yes', 'No'],
  }),
  field({ id: 'gender', label: 'Gender', plan: 'left', kind: 'select' }),
];

interface Fakes extends Partial<AutofillDeps> {
  scans?: (PageScan | null)[][];
  failFill?: string[];
  /** What the page's outline is; none by default. */
  outline?: PageOutline | null;
  /** The scan the page guide's reading gives. */
  guided?: PageScan | null;
  acted?: ActReport;
}

function fakes(over: Fakes = {}) {
  const fills: Extract<PageRequest, { type: 'jobcrawler.fill' }>[] = [];
  const asked: PageRequest[] = [];
  const outlines: PageOutline[] = [];
  const opened: [string, number][] = [];
  const started: Parameters<AutofillDeps['startAutofill']>[0][] = [];
  const saved: Parameters<AutofillDeps['saveCoverLetter']>[0][] = [];
  const answers: Parameters<AutofillDeps['saveAnswer']>[0][] = [];
  let scanRound = 0;
  const scans = over.scans ?? [[{ form: true, builder: 'greenhouse', fields: FIELDS, dialog: false }]];
  const deps: AutofillDeps = {
    waitForLoad: async () => {},
    inject: async () => scans[0]!.map((_, i) => i),
    ask: async <T>(_tab: number, frameId: number, request: PageRequest) => {
      asked.push(request);
      if (request.type === 'jobcrawler.outline') return (over.outline ?? null) as T;
      if (request.type === 'jobcrawler.act') return (over.acted ?? { done: true, open: null }) as T;
      if (request.type === 'jobcrawler.scan' && request.guide) return (over.guided ?? null) as T;
      if (request.type === 'jobcrawler.scan') {
        const round = scans[Math.min(scanRound, scans.length - 1)]!;
        if (frameId === round.length - 1) scanRound++;
        return round[frameId] as T;
      }
      fills.push(request);
      const report: FillReport = {};
      for (const { fieldId } of request.values) report[fieldId] = !over.failFill?.includes(fieldId);
      for (const file of request.files) report[file.fieldId] = true;
      return report as T;
    },
    getProfile: async () => profile,
    cvFile: async () => ({ url: 'https://bucket.test/cv', fileName: 'Thandi CV.pdf' }),
    fetchBytes: async () => new TextEncoder().encode('%PDF').buffer as ArrayBuffer,
    startAutofill: async (input) => {
      started.push(input);
      return {
        runId: RUN_ID,
        answers: [{ fieldId: 'q-why', value: 'I close books well.', source: 'ai' }],
        question: FIELDS[5]!,
        left: [],
      } satisfies AutofillStep;
    },
    answerAutofill: async () => ({
      runId: RUN_ID,
      answers: [
        { fieldId: 'q-why', value: 'I close books well.', source: 'ai' },
        { fieldId: 'q-visa', value: 'No', source: 'you' },
      ],
      question: null,
      left: [],
    }),
    saveCoverLetter: async (input) => void saved.push(input),
    saveAnswer: async (input) => void answers.push(input),
    guide: async (outline) => {
      outlines.push(outline);
      throw new Error('No guide in this test');
    },
    openTab: async (url, opener) => {
      opened.push([url, opener]);
      return 9;
    },
    sleep: async () => {},
    ...over,
  };
  return { deps, fills, started, saved, answers, asked, outlines, opened };
}

const status = (view: FormView) => Object.fromEntries(view.rows.map((row) => [row.fieldId, row.status]));

describe('autofill', () => {
  it('fills the profile and the CV, sends the rest to the workflow, and asks what it must', async () => {
    const { deps, fills, started } = fakes();
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    expect(view.status).toBe('form');
    expect(fills[0]!.values).toEqual([
      { fieldId: 'first_name', value: 'Thandi' },
      { fieldId: 'email', value: 'thandi@example.com' },
    ]);
    expect(fills[0]!.files).toEqual([
      {
        fieldId: 'resume',
        name: 'Thandi CV.pdf',
        base64: bytesToBase64(new TextEncoder().encode('%PDF').buffer as ArrayBuffer),
      },
    ]);
    // The phone the profile lacks goes with the questions; the left field never leaves the page.
    expect(started[0]!.fields.map((f) => f.id)).toEqual(['phone', 'q-why', 'q-visa']);
    expect(started[0]!.fields[0]).toEqual({ id: 'phone', label: 'Phone', kind: 'text', required: false, options: [] });
    expect(fills[1]!.values).toEqual([{ fieldId: 'q-why', value: 'I close books well.' }]);
    expect(status(view)).toEqual({
      first_name: 'filled',
      email: 'filled',
      phone: 'needs_you',
      resume: 'filled',
      'q-why': 'ai',
      'q-visa': 'needs_you',
      gender: 'left',
    });
    expect(view.rows.find((r) => r.fieldId === 'resume')!.note).toBe('Thandi CV.pdf');
    expect(view.rows[0]!.label).toBe('First Name');
    expect(view.question?.id).toBe('q-visa');
    expect(progress(view.rows)).toEqual({ done: 4, total: 7 });
  });

  it('fills the answer to a question, and only what is new', async () => {
    const { deps, fills } = fakes();
    const autofill = createAutofill(deps);
    const first = (await autofill.start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    fills.length = 0;
    const next = await autofill.answer({ view: first, answer: 'No', save: true });
    expect(fills).toHaveLength(1);
    expect(fills[0]!.values).toEqual([{ fieldId: 'q-visa', value: 'No' }]);
    expect(next.question).toBeNull();
    expect(status(next)['q-visa']).toBe('filled');
    expect(status(next)['q-why']).toBe('ai');
  });

  it('leaves to the person what the page wouldn’t take, and what nobody answered', async () => {
    const { deps } = fakes({
      failFill: ['email'],
      startAutofill: async () => ({ runId: RUN_ID, answers: [], question: null, left: ['phone', 'q-why'] }),
    });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    expect(status(view)).toMatchObject({ email: 'left', phone: 'left', 'q-why': 'left', 'q-visa': 'needs_you' });
  });

  it('lets the person answer, or edit, the open questions the workflow was asked', async () => {
    const { deps } = fakes({
      startAutofill: async () => ({
        runId: RUN_ID,
        answers: [{ fieldId: 'q-why', value: 'I close books well.', source: 'ai' }],
        question: null,
        left: ['phone'],
      }),
    });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    const row = (id: string) => view.rows.find((r) => r.fieldId === id)!;
    // The AI's draft and an open question nobody answered; not the profile's fields, files, choices or the left ones.
    expect(row('q-why')).toMatchObject({ status: 'ai', value: 'I close books well.' });
    expect(view.rows.filter(editable).map((r) => r.fieldId)).toEqual(['phone', 'q-why']);
  });

  it('puts the person’s answer in its field and keeps it when asked', async () => {
    const { deps, fills, answers } = fakes();
    const autofill = createAutofill(deps);
    const first = (await autofill.start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    fills.length = 0;
    const next = await autofill.put({
      view: first,
      fieldId: 'q-why',
      value: 'I closed the month in five days.',
      save: true,
    });
    expect(fills[0]!.values).toEqual([{ fieldId: 'q-why', value: 'I closed the month in five days.' }]);
    expect(answers).toEqual([
      { profileId: PROFILE_ID, question: 'Why us?', answer: 'I closed the month in five days.' },
    ]);
    expect(next.rows.find((r) => r.fieldId === 'q-why')).toMatchObject({
      status: 'filled',
      value: 'I closed the month in five days.',
    });
    // The question still waiting stays where it was.
    expect(next.question?.id).toBe('q-visa');

    fills.length = 0;
    await autofill.put({ view: next, fieldId: 'q-why', value: 'Again.', save: false });
    expect(answers).toHaveLength(1);
    // A field that isn't an open question isn't touched.
    expect(await autofill.put({ view: next, fieldId: 'email', value: 'x', save: false })).toBe(next);
  });

  it('attaches no file for a pasted CV', async () => {
    const { deps, fills } = fakes({ getProfile: async () => ({ ...profile, cvFileName: 'pasted.txt' }) });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    expect(fills[0]!.files).toEqual([]);
    expect(status(view).resume).toBe('left');
  });

  it('takes the frame with the form, waiting for a page that draws it late', async () => {
    const late = fakes({
      scans: [
        [{ form: false, embedded: null }, null],
        [
          { form: false, embedded: null },
          { form: true, builder: 'lever', fields: FIELDS.slice(0, 2), dialog: false },
        ],
      ],
      startAutofill: async () => {
        throw new Error('not reached');
      },
    });
    const view = (await createAutofill(late.deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    expect(view.builder).toBe('lever');
    expect(view.frameId).toBe(1);
    expect(view.runId).toBeNull();
  });

  it('keeps what the page already holds, and sends it nowhere', async () => {
    const { deps, fills, started } = fakes({
      scans: [
        [
          {
            form: true,
            builder: 'workday',
            fields: [
              field({ id: 'country--country', label: 'Country*', plan: 'done', kind: 'select', required: true }),
              ...FIELDS.slice(0, 2),
            ],
            dialog: false,
          },
        ],
      ],
      startAutofill: async () => {
        throw new Error('not reached');
      },
    });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    expect(status(view)).toEqual({ 'country--country': 'filled', first_name: 'filled', email: 'filled' });
    expect(fills[0]!.values.map((v) => v.fieldId)).toEqual(['first_name', 'email']);
    expect(started).toHaveLength(0);
  });

  it('takes a form page with nothing to fill once it has had time to draw', async () => {
    const { deps } = fakes({ scans: [[{ form: true, builder: 'workday', fields: [], dialog: false }]] });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    expect(view.status).toBe('form');
    expect(view.rows).toEqual([]);
  });

  it('keeps the cover letter out of the questions, then types it in or attaches it as a text file', async () => {
    const JOB_ID = '33333333-3333-4333-8333-333333333333';
    const fields = [
      ...FIELDS.slice(0, 2),
      field({ id: 'cover_file', label: 'Cover Letter', plan: 'cover', kind: 'file' }),
      field({ id: 'cover_text', label: 'Cover note', plan: 'cover', kind: 'textarea' }),
    ];
    const { deps, fills, started, saved } = fakes({
      scans: [[{ form: true, builder: 'lever', fields, dialog: false }]],
    });
    const autofill = createAutofill(deps);
    const view = (await autofill.start({ tabId: 7, profileId: PROFILE_ID, jobId: JOB_ID })) as FormView;
    expect(started).toHaveLength(0);
    expect(status(view)).toMatchObject({ cover_file: 'left', cover_text: 'left' });
    expect(view.rows.filter((row) => row.cover).map((row) => row.cover)).toEqual(['file', 'text']);

    const text = 'Dear Hiring Manager,\n\nHello.\n\nKind regards,\nThandi Nkosi';
    const after = await autofill.cover({ view, jobId: JOB_ID, text });
    expect(saved).toEqual([{ profileId: PROFILE_ID, jobId: JOB_ID, text }]);
    const fill = fills.at(-1)!;
    expect(fill.values).toEqual([{ fieldId: 'cover_text', value: text }]);
    expect(fill.files).toEqual([
      {
        fieldId: 'cover_file',
        name: 'Thandi Nkosi Cover letter.txt',
        base64: bytesToBase64(new TextEncoder().encode(text).buffer as ArrayBuffer),
      },
    ]);
    expect(status(after)).toMatchObject({ cover_file: 'filled', cover_text: 'filled' });
    expect(after.rows.find((row) => row.fieldId === 'cover_text')!.note).toBe('Cover letter');
  });

  it('says when there is no form, naming a builder’s frame it may not read', async () => {
    const { deps } = fakes({ scans: [[{ form: false, embedded: 'https://job-boards.greenhouse.io' }]] });
    expect(await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })).toEqual({
      status: 'no_form',
      tabId: 7,
      frameId: 0,
      embedded: 'https://job-boards.greenhouse.io',
      guide: null,
    });
  });

  it('says when it may not read the page', async () => {
    const { deps } = fakes({
      inject: async () => {
        throw new Error('Cannot access contents of the page');
      },
    });
    expect(await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })).toEqual({
      status: 'no_access',
    });
  });
});

const outline = (over: Partial<PageOutline> = {}): PageOutline => ({
  url: 'https://jobs.example.com/job/123',
  title: 'Software Engineer · Example',
  headings: ['Software Engineer', 'Welcome back, Thandi Nkosi'],
  dialogs: [],
  hasPassword: false,
  hasCaptcha: false,
  hasMedia: false,
  fields: [],
  actions: [
    { ref: 'a1', label: 'Apply now', opensHost: 'apply.example.org', inDialog: false },
    { ref: 'a2', label: 'Submit application', opensHost: null, inDialog: false },
  ],
  ...over,
});

const NO_FORM: PageScan = { form: false, embedded: null };

describe('the page guide in autofill', () => {
  it('asks about a page with no form, without the person in it, and offers the way on', async () => {
    const guide: PageGuide = {
      kind: 'job_ad',
      message: 'This is the ad. Apply on the employer’s site.',
      next: { ref: 'a1', label: 'whatever the AI said', opensHost: null },
      fields: [],
    };
    const { deps, outlines } = fakes({
      scans: [[NO_FORM]],
      outline: outline(),
      guide: async (o) => (outlines.push(o), guide),
    });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as NoFormView;
    expect(outlines[0]!.headings).toEqual(['Software Engineer', 'Welcome back, [you]']);
    expect(view).toMatchObject({ status: 'no_form', tabId: 7, frameId: 0, embedded: null });
    // The label and host are the page's own, not the AI's.
    expect(view.guide).toMatchObject({
      kind: 'job_ad',
      next: { ref: 'a1', label: 'Apply now', opensHost: 'apply.example.org' },
    });
  });

  it('never offers to press a button that submits, whatever the guide says', async () => {
    const { deps } = fakes({
      scans: [[NO_FORM]],
      outline: outline(),
      guide: async () => ({
        kind: 'review',
        message: 'Send it.',
        next: { ref: 'a2', label: 'Next', opensHost: null },
        fields: [],
      }),
    });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as NoFormView;
    expect(view.guide!.next).toBeNull();
  });

  it('fills a form no adapter knows the way the guide reads it', async () => {
    const fields = [
      field({ id: '#role', label: 'Job title / role', plan: 'profile', key: 'currentTitle' }),
      field({ id: '#why', label: 'Why this job?', plan: 'question', kind: 'textarea' }),
    ];
    const guide: PageGuide = {
      kind: 'profile',
      message: 'Complete your profile on this site.',
      next: { ref: 'a3', label: 'Save and continue', opensHost: null },
      fields: [
        { id: '#role', use: 'profile', key: 'currentTitle' },
        { id: '#why', use: 'question', key: null },
      ],
    };
    const { deps, asked } = fakes({
      scans: [[NO_FORM]],
      outline: outline({
        fields: fields.map(({ id, label, kind }) => ({ id, label, kind, required: false, options: [], filled: false })),
        actions: [{ ref: 'a3', label: 'Save and continue', opensHost: null, inDialog: false }],
      }),
      guide: async () => guide,
      guided: { form: true, builder: 'generic', fields, dialog: false },
    });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    expect(asked).toContainEqual({ type: 'jobcrawler.scan', guide: guide.fields });
    expect(view).toMatchObject({ status: 'form', builder: 'generic', guide: { kind: 'profile' } });
    expect(view.guide!.next).toEqual({ ref: 'a3', label: 'Save and continue', opensHost: null });
  });

  it('leaves signing in to the person, whatever fields the page has', async () => {
    const { deps, asked } = fakes({
      scans: [[NO_FORM]],
      outline: outline({
        hasPassword: true,
        fields: [{ id: '#user', label: 'Email', kind: 'text', required: true, options: [], filled: false }],
      }),
      guide: async () => ({
        kind: 'sign_in',
        message: 'Sign in on the page.',
        next: null,
        fields: [{ id: '#user', use: 'profile', key: 'email' }],
      }),
    });
    const view = await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null });
    expect(view).toMatchObject({ status: 'no_form', guide: { kind: 'sign_in' } });
    expect(asked.filter((r) => r.type === 'jobcrawler.fill')).toEqual([]);
  });

  it('reads the page itself when the api can’t say', async () => {
    const { deps } = fakes({ scans: [[NO_FORM]], outline: outline({ hasPassword: true }) });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as NoFormView;
    expect(view.guide).toMatchObject({ kind: 'sign_in', next: null });
  });

  it('asks about a pop-up in front of a known form, and still fills it', async () => {
    const { deps, outlines } = fakes({
      scans: [[{ form: true, builder: 'pnet', fields: FIELDS.slice(0, 2), dialog: true }]],
      outline: outline({ dialogs: ['Your profile is incomplete'] }),
    });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    expect(outlines).toHaveLength(1);
    expect(view.builder).toBe('pnet');
    expect(view.guide).not.toBeNull();
    expect(status(view)).toEqual({ first_name: 'filled', email: 'filled' });
  });

  it('asks nothing about a known form with nothing in front of it', async () => {
    const { deps, outlines } = fakes({ outline: outline() });
    const view = (await createAutofill(deps).start({ tabId: 7, profileId: PROFILE_ID, jobId: null })) as FormView;
    expect(outlines).toEqual([]);
    expect(view.guide).toBeNull();
  });

  it('presses the way on, opening a link meant for a new tab beside this one', async () => {
    const opening = fakes({ acted: { done: true, open: 'https://apply.example.org/job/1' } });
    expect(await createAutofill(opening.deps).act({ tabId: 7, frameId: 0, ref: 'a1' })).toEqual({
      tabId: 9,
      done: true,
    });
    expect(opening.opened).toEqual([['https://apply.example.org/job/1', 7]]);

    const pressed = fakes();
    expect(await createAutofill(pressed.deps).act({ tabId: 7, frameId: 0, ref: 'a1' })).toEqual({
      tabId: 7,
      done: true,
    });
    const gone = fakes({ acted: { done: false, open: null } });
    expect(await createAutofill(gone.deps).act({ tabId: 7, frameId: 0, ref: 'a1' })).toEqual({ tabId: 7, done: false });
  });
});

describe('bytesToBase64', () => {
  it('encodes large files in pieces', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256);
    expect(Buffer.from(bytesToBase64(bytes.buffer), 'base64').equals(Buffer.from(bytes))).toBe(true);
  });
});
