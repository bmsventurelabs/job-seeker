// The autofill assistant from docs/Job Crawler Extension UI.html: the form found and how much of it is filled, each
// field's state, and the question the workflow is waiting on. The person reviews and presses Submit on the page.
// Where the form asks for a cover letter, a card writes one for the job to review and edit first (the mockup has no
// such card). Once the person has submitted on the page, "I submitted" adds the application to the tracker.
import { type FormBuilder, type FormField, MAX_COVER_LETTER_CHARS } from '@job-crawler/contracts';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { ask } from '@/lib/ask';
import { type AutofillView, type FormView, progress, type RowStatus } from '@/lib/autofill';
import type { PageChanged } from '@/lib/page';
import { BackIcon, isLimit, Notice, type Problem, ProblemLine, problemText, SearchIcon } from './parts';

const BUILDERS: Record<FormBuilder, string> = {
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  workday: 'Workday',
  ashby: 'Ashby',
  successfactors: 'SuccessFactors',
  pnet: 'PNet',
  careers24: 'Careers24',
  generic: 'Application',
};
const STATUS: Record<RowStatus, string> = {
  filled: 'Filled',
  ai: 'AI draft · review',
  needs_you: 'Needs you',
  left: 'Left for you',
};
/** Up to this many options show as buttons; more, as a list. */
const MAX_BUTTONS = 6;

export interface AutofillJob {
  id: string;
  title: string;
  company: string;
  applyUrl: string;
}

interface AutofillScreenProps {
  profileId: string;
  job: AutofillJob;
  tabId: number;
  onBack(): void;
  onSignedOut(): void;
}

/** Asks for a site; Chrome shows its prompt only the first time. Needs the click that called it. */
const allow = (origin: string) => browser.permissions.request({ origins: [`${origin}/*`] }).catch(() => false);

export function AutofillScreen({ profileId, job, tabId, onBack, onSignedOut }: AutofillScreenProps) {
  const [view, setView] = useState<AutofillView | undefined>(undefined);
  const [error, setError] = useState<Problem>('');
  const [busy, setBusy] = useState(true);
  // One scan at a time; a page that moves on during one is scanned once it ends.
  const scanning = useRef(false);
  const again = useRef(false);

  /**
   * The page's form, read and filled; null when a scan is already running. `queue`: the page has changed since that
   * scan began, so it runs again once it ends.
   */
  const read = useCallback(
    async (queue: boolean) => {
      if (scanning.current) {
        if (queue) again.current = true;
        return null;
      }
      scanning.current = true;
      let reply;
      do {
        again.current = false;
        reply = await ask('autofill.start', { profileId, jobId: job.id, tabId });
      } while (again.current);
      scanning.current = false;
      return reply;
    },
    [profileId, job.id, tabId],
  );

  const scan = useCallback(
    (queue = false) =>
      read(queue).then((reply) => {
        if (!reply) return;
        setBusy(false);
        if (reply.ok) {
          setError('');
          setView(reply.data);
        } else if (reply.code === 'signed_out') onSignedOut();
        else setError(reply);
      }),
    [read, onSignedOut],
  );

  useEffect(() => {
    void scan();
  }, [scan]);

  // A form shown a page at a time (Workday): each new page the person continues to is read and filled in turn.
  useEffect(() => {
    const listener = (message: PageChanged, sender: { tab?: { id?: number } }) => {
      if (message?.type !== 'jobcrawler.page-changed' || sender.tab?.id !== tabId) return false;
      setBusy(true);
      setView(undefined);
      void scan(true);
      return false;
    };
    browser.runtime.onMessage.addListener(listener);
    return () => browser.runtime.onMessage.removeListener(listener);
  }, [scan, tabId]);

  async function scanAgain(origin?: string) {
    // The click is what lets Chrome ask, so the permission comes before anything else.
    if (origin && !(await allow(origin))) {
      setError('Job Crawler can only fill the form once you allow it on that site.');
      return;
    }
    setBusy(true);
    setError('');
    await scan();
  }

  /** Keeps the letter and puts it in the form; the panel's error line says what went wrong. */
  async function putLetter(form: FormView, text: string) {
    setBusy(true);
    setError('');
    const reply = await ask('autofill.cover', { view: form, jobId: job.id, text });
    setBusy(false);
    if (reply.ok) setView(reply.data);
    else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply.message);
  }

  const [tracked, setTracked] = useState<'no' | 'saving' | 'yes'>('no');

  async function submitted() {
    setTracked('saving');
    setError('');
    const reply = await ask('applications.create', { jobId: job.id, profileId });
    if (reply.ok) setTracked('yes');
    else {
      setTracked('no');
      if (reply.code === 'signed_out') onSignedOut();
      else setError(reply.message);
    }
  }

  async function answer(form: FormView, value: string, save: boolean) {
    setBusy(true);
    setError('');
    const reply = await ask('autofill.answer', { view: form, answer: value, save });
    setBusy(false);
    if (reply.ok) setView(reply.data);
    else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply.message);
  }

  return (
    <div className="screen">
      <header className="bar autofill-bar">
        <button className="icon back" aria-label="Back to job" onClick={onBack}>
          <BackIcon />
        </button>
        <div className="autofill-title">
          <span className="autofill-job">Apply · {job.title}</span>
          <span className="muted small">{job.company} · on this tab</span>
        </div>
      </header>
      <main className="content detail">
        <ProblemLine problem={error} />
        {!view ? (
          error ? (
            !isLimit(error) && (
              <Notice action={{ label: 'Try again', run: () => void scan() }}>{problemText(error)}</Notice>
            )
          ) : (
            <Notice>Looking for the application form…</Notice>
          )
        ) : view.status === 'form' ? (
          <FormProgress
            view={view}
            busy={busy}
            onAnswer={(value, save) => void answer(view, value, save)}
            cover={
              view.rows.some((row) => row.cover) && (
                <CoverLetterCard
                  profileId={profileId}
                  jobId={job.id}
                  busy={busy}
                  used={view.rows.some((row) => row.cover && row.status === 'filled')}
                  onUse={(text) => void putLetter(view, text)}
                  onSignedOut={onSignedOut}
                />
              )
            }
          />
        ) : (
          <NoForm view={view} busy={busy} applyOrigin={new URL(job.applyUrl).origin} onScan={scanAgain} />
        )}
      </main>
      <div className="detail-foot">
        {tracked === 'yes' ? (
          <p className="small center tracked" role="status">
            ✓ Added to your tracker
          </p>
        ) : (
          <button className="primary" disabled={tracked === 'saving'} onClick={() => void submitted()}>
            {tracked === 'saving' ? 'Adding…' : 'I submitted — add to tracker'}
          </button>
        )}
        <p className="small muted center">
          {view?.status === 'form' && (view.builder === 'workday' || view.builder === 'pnet')
            ? 'Review each page, then continue on the page. Job Crawler fills the next one.'
            : 'Review, then submit on the page.'}
        </p>
      </div>
    </div>
  );
}

function FormProgress({
  view,
  busy,
  onAnswer,
  cover,
}: {
  view: FormView;
  busy: boolean;
  onAnswer(value: string, save: boolean): void;
  cover: ReactNode;
}) {
  const { done, total } = progress(view.rows);
  return (
    <>
      <section className="panel">
        <div className="found">
          <span className="found-label">✓ {BUILDERS[view.builder]} form found</span>
          <strong>
            {done} / {total} fields
          </strong>
        </div>
        <div className="progress-track" aria-hidden="true">
          <span className="progress-bar" style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
        </div>
      </section>

      <section className="panel rows" aria-label="Fields">
        {view.rows.length === 0 && <p className="small muted">Nothing to fill on this page.</p>}
        {view.rows.map((row) => (
          <div className="fill-row" key={row.fieldId}>
            <span className="fill-label">{row.label}</span>
            <span className="fill-status" data-status={row.status}>
              {row.note ?? STATUS[row.status]}
            </span>
          </div>
        ))}
      </section>

      {view.question && <Question key={view.question.id} field={view.question} busy={busy} onAnswer={onAnswer} />}
      {cover}
    </>
  );
}

interface CoverLetterCardProps {
  profileId: string;
  jobId: string;
  busy: boolean;
  /** The letter is in the form already. */
  used: boolean;
  onUse(text: string): void;
  onSignedOut(): void;
}

function CoverLetterCard({ profileId, jobId, busy, used, onUse, onSignedOut }: CoverLetterCardProps) {
  const [text, setText] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<Problem>('');

  async function write(fresh: boolean) {
    setWriting(true);
    setError('');
    const reply = await ask('coverLetters.write', { profileId, jobId, fresh });
    setWriting(false);
    if (reply.ok) setText(reply.data.text);
    else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply);
  }

  return (
    <section className="panel question cover-letter" aria-labelledby="cover-label">
      <span className="question-kicker">
        {used ? 'Cover letter · in the form' : 'This form asks for a cover letter'}
      </span>
      <span className="question-label" id="cover-label">
        Cover letter
      </span>
      <ProblemLine problem={error} />
      {text === null ? (
        <button className="primary" disabled={busy || writing} onClick={() => void write(false)}>
          {writing ? 'Writing…' : 'Write cover letter'}
        </button>
      ) : (
        <form
          className="answer"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) onUse(text);
          }}
        >
          <textarea
            aria-label="Your cover letter"
            rows={12}
            maxLength={MAX_COVER_LETTER_CHARS}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="primary" disabled={busy || writing || !text.trim()}>
            Use this letter
          </button>
          <button type="button" className="choice" disabled={busy || writing} onClick={() => void write(true)}>
            {writing ? 'Writing…' : 'Write again'}
          </button>
        </form>
      )}
    </section>
  );
}

function Question({
  field,
  busy,
  onAnswer,
}: {
  field: FormField;
  busy: boolean;
  onAnswer(value: string, save: boolean): void;
}) {
  const [save, setSave] = useState(true);
  const [value, setValue] = useState('');
  const choice = field.kind === 'select' || field.kind === 'radio' || field.kind === 'checkbox';
  const buttons = choice && field.options.length > 0 && field.options.length <= MAX_BUTTONS;

  return (
    <section className="panel question" aria-labelledby="question-label">
      <span className="question-kicker">Question for you</span>
      <span className="question-label" id="question-label">
        {field.label}
      </span>
      {buttons ? (
        <div className="choices">
          {field.options.map((option) => (
            <button className="choice" key={option} disabled={busy} onClick={() => onAnswer(option, save)}>
              {option}
            </button>
          ))}
        </div>
      ) : (
        <form
          className="answer"
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) onAnswer(value, save);
          }}
        >
          {choice ? (
            <select aria-label="Your answer" value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">Choose…</option>
              {field.options.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          ) : (
            <textarea aria-label="Your answer" rows={3} value={value} onChange={(e) => setValue(e.target.value)} />
          )}
          <button className="primary" disabled={busy || !value.trim()}>
            Use this answer
          </button>
        </form>
      )}
      <label className="save-answer">
        <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
        Save this answer to my profile
      </label>
    </section>
  );
}

interface NoFormProps {
  view: Exclude<AutofillView, FormView>;
  busy: boolean;
  applyOrigin: string;
  onScan(origin?: string): void;
}

function NoForm({ view, busy, applyOrigin, onScan }: NoFormProps) {
  const embedded = view.status === 'no_form' ? view.embedded : null;
  return (
    <section className="panel no-form">
      <div className="no-form-icon">
        <SearchIcon />
      </div>
      {embedded ? (
        <>
          <h2>The form is in a frame from {new URL(embedded).host}</h2>
          <p>Allow Job Crawler there to fill it.</p>
          <button className="primary" disabled={busy} onClick={() => onScan(embedded)}>
            Allow and scan again
          </button>
        </>
      ) : (
        <>
          <h2>
            {view.status === 'no_access' ? 'Job Crawler can’t read this page' : 'No application form on this page'}
          </h2>
          <p>Open the application form, then scan again.</p>
          <button
            className="primary"
            disabled={busy}
            onClick={() => onScan(view.status === 'no_access' ? applyOrigin : undefined)}
          >
            Scan again
          </button>
        </>
      )}
    </section>
  );
}
