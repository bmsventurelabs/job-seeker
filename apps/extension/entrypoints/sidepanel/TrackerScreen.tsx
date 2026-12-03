// The application tracker from docs/Job Crawler Extension UI.html: counts by status, the follow-ups due, and every
// application with its status. Manual by design: "I submitted" on the autofill screen or Add puts a row here, and the
// person changes it. The edit screen and the follow-up email screen aren't in the mockup; they hold what the plan says
// the person edits (notes, follow-up dates) and the AI-drafted follow-up email.
import {
  APPLICATION_STATUSES,
  type Application,
  type ApplicationStatus,
  type ApplicationUpdate,
  MAX_APPLICATION_NOTES_CHARS,
} from '@job-crawler/contracts';
import { southAfricanDay } from '@job-crawler/core';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { ask } from '@/lib/ask';
import { COUNTED, counts, due, dueLine, shortDay, STATUS_LABELS, toCsv } from '@/lib/tracker';
import { BackIcon, ClockIcon, Notice, PlusIcon, type Problem, ProblemLine, TrashIcon } from './parts';

interface TrackerScreenProps {
  footer: ReactNode;
  onSignedOut(): void;
}

type Open = { kind: 'edit'; application: Application | null } | { kind: 'email'; application: Application } | null;

export function TrackerScreen({ footer, onSignedOut }: TrackerScreenProps) {
  const [applications, setApplications] = useState<Application[] | undefined>(undefined);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Open>(null);
  /** The application asking "Delete?" in its row, and whether that delete is under way. */
  const [deleting, setDeleting] = useState<{ id: string; busy: boolean } | null>(null);

  const load = useCallback(
    () =>
      ask('applications.list').then((reply) => {
        if (reply.ok) {
          setError('');
          setApplications(reply.data.applications);
        } else if (reply.code === 'signed_out') onSignedOut();
        else setError(reply.message);
      }),
    [onSignedOut],
  );

  useEffect(() => {
    void load();
  }, [load]);

  /** Saves a change from the list, showing it at once. */
  async function update(application: Application, patch: ApplicationUpdate) {
    setApplications((list) => list?.map((a) => (a.id === application.id ? { ...a, ...patch } : a)));
    const reply = await ask('applications.update', { applicationId: application.id, ...patch });
    if (reply.ok) {
      setError('');
      setApplications((list) => list?.map((a) => (a.id === application.id ? reply.data : a)));
    } else if (reply.code === 'signed_out') onSignedOut();
    else {
      setError(reply.message);
      void load();
    }
  }

  async function remove(application: Application) {
    setDeleting({ id: application.id, busy: true });
    const reply = await ask('applications.delete', { applicationId: application.id });
    setDeleting(null);
    if (reply.ok) {
      setError('');
      setApplications((list) => list?.filter((a) => a.id !== application.id));
    } else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply.message);
  }

  if (open?.kind === 'edit') {
    return (
      <ApplicationEditor
        application={open.application}
        onDone={(changed) => {
          setOpen(null);
          if (changed) void load();
        }}
        onSignedOut={onSignedOut}
      />
    );
  }
  if (open?.kind === 'email') {
    return (
      <FollowUpEmailScreen application={open.application} onBack={() => setOpen(null)} onSignedOut={onSignedOut} />
    );
  }

  const today = southAfricanDay();
  const tally = applications && counts(applications);
  const dueNow = applications ? due(applications, today) : [];

  return (
    <div className="screen">
      <header className="bar">
        <h1 className="screen-title">Tracker</h1>
        <div className="row">
          <button
            className="secondary compact"
            disabled={!applications?.length}
            onClick={() => applications && download(toCsv(applications))}
          >
            Export
          </button>
          <button className="primary compact" onClick={() => setOpen({ kind: 'edit', application: null })}>
            <PlusIcon />
            Add
          </button>
        </div>
      </header>
      <main className="content tracker">
        {error && <p role="status">{error}</p>}
        {!applications || !tally ? (
          error ? (
            <Notice action={{ label: 'Try again', run: () => void load() }}>{error}</Notice>
          ) : (
            <Notice>Loading…</Notice>
          )
        ) : (
          <>
            <section className="tiles" aria-label="Applications by status">
              {COUNTED.map((status) => (
                <div className="tile" data-status={status} key={status}>
                  <strong>{tally[status]}</strong>
                  <span>{STATUS_LABELS[status]}</span>
                </div>
              ))}
            </section>

            {dueNow.length > 0 && (
              <section className="panel due" aria-labelledby="due-title">
                <h3 id="due-title">
                  <ClockIcon />
                  Follow-ups due
                </h3>
                {dueNow.map((application) => (
                  <div className="due-row" key={application.id}>
                    <div className="due-text">
                      <span className="due-name">
                        {application.company} · {application.title}
                      </span>
                      <span className="muted small">{dueLine(application, today)}</span>
                    </div>
                    <div className="due-actions">
                      <button className="secondary compact" onClick={() => setOpen({ kind: 'email', application })}>
                        Draft email
                      </button>
                      <button
                        className="secondary compact"
                        onClick={() => void update(application, { followUpOn: null })}
                      >
                        Mark done
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            )}

            <div className="list-head">
              <h2>All applications</h2>
              <span className="muted small">Newest first</span>
            </div>
            {applications.length === 0 ? (
              <Notice title="Nothing tracked yet">
                Press “I submitted” after applying from Job Crawler, or Add one you made elsewhere.
              </Notice>
            ) : (
              <ul className="applications" aria-label="All applications">
                {applications.map((application) =>
                  deleting?.id === application.id ? (
                    <li className="application" data-confirm key={application.id} role="group" aria-label="Delete?">
                      <span className="application-confirm">
                        Delete <strong>{application.title}</strong>?
                      </span>
                      <button className="secondary compact" onClick={() => setDeleting(null)}>
                        Keep
                      </button>
                      <button className="danger" disabled={deleting.busy} onClick={() => void remove(application)}>
                        {deleting.busy ? 'Deleting…' : 'Delete'}
                      </button>
                    </li>
                  ) : (
                    <li className="application" key={application.id}>
                      <button className="application-open" onClick={() => setOpen({ kind: 'edit', application })}>
                        <span className="application-title">{application.title}</span>
                        <span className="muted small">
                          {application.company} · {shortDay(application.appliedAt)}
                        </span>
                      </button>
                      <select
                        className="status-select"
                        data-status={application.status}
                        aria-label={`Status of ${application.title} at ${application.company}`}
                        value={application.status}
                        onChange={(e) => void update(application, { status: e.target.value as ApplicationStatus })}
                      >
                        {APPLICATION_STATUSES.map((status) => (
                          <option key={status} value={status}>
                            {STATUS_LABELS[status]}
                          </option>
                        ))}
                      </select>
                      <button
                        className="row-delete"
                        aria-label={`Delete ${application.title} at ${application.company}`}
                        onClick={() => setDeleting({ id: application.id, busy: false })}
                      >
                        <TrashIcon />
                      </button>
                    </li>
                  ),
                )}
              </ul>
            )}
          </>
        )}
      </main>
      {footer}
    </div>
  );
}

/** Saves the CSV through the browser's own download, so no permission is needed. */
function download(csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `Job Crawler applications ${southAfricanDay()}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Draft {
  title: string;
  company: string;
  url: string;
  status: ApplicationStatus;
  appliedAt: string;
  followUpOn: string;
  notes: string;
}

const draftOf = (application: Application | null): Draft => ({
  title: application?.title ?? '',
  company: application?.company ?? '',
  url: application?.url ?? '',
  status: application?.status ?? 'applied',
  appliedAt: application?.appliedAt ?? southAfricanDay(),
  followUpOn: application?.followUpOn ?? '',
  notes: application?.notes ?? '',
});

const isWebUrl = (value: string) => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

interface ApplicationEditorProps {
  /** null to add one. */
  application: Application | null;
  onDone(changed: boolean): void;
  onSignedOut(): void;
}

function ApplicationEditor({ application, onDone, onSignedOut }: ApplicationEditorProps) {
  const [draft, setDraft] = useState(() => draftOf(application));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [letter, setLetter] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const url = draft.url.trim();
  const problem = !draft.title.trim()
    ? 'Add the role.'
    : !draft.company.trim()
      ? 'Add the company.'
      : url && !isWebUrl(url)
        ? 'The job link must start with http:// or https://.'
        : !draft.appliedAt
          ? 'Add the day you applied.'
          : '';

  async function save() {
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    const fields = {
      title: draft.title.trim(),
      company: draft.company.trim(),
      url: url || null,
      status: draft.status,
      appliedAt: draft.appliedAt,
      notes: draft.notes,
    };
    const reply = application
      ? await ask('applications.update', {
          applicationId: application.id,
          ...fields,
          followUpOn: draft.followUpOn || null,
        })
      : await ask('applications.create', fields);
    // A new one gets the follow-up the api suggests unless the person picked a day.
    const final =
      reply.ok && !application && draft.followUpOn && draft.followUpOn !== reply.data.followUpOn
        ? await ask('applications.update', { applicationId: reply.data.id, followUpOn: draft.followUpOn })
        : reply;
    setBusy(false);
    if (final.ok) onDone(true);
    else if (final.code === 'signed_out') onSignedOut();
    else setError(final.message);
  }

  async function remove() {
    if (!application) return;
    setBusy(true);
    const reply = await ask('applications.delete', { applicationId: application.id });
    setBusy(false);
    if (reply.ok) onDone(true);
    else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply.message);
  }

  async function showLetter() {
    if (!application) return;
    const reply = await ask('applications.coverLetter', { applicationId: application.id });
    if (reply.ok) setLetter(reply.data.text);
    else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply.message);
  }

  return (
    <div className="screen">
      <header className="bar editor-bar">
        <button className="icon back" aria-label="Back to tracker" onClick={() => onDone(false)}>
          <BackIcon />
        </button>
        <h1 className="screen-title">{application ? 'Application' : 'Add an application'}</h1>
      </header>
      <main className="content">
        <form
          className="panel"
          id="application-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="field">
            Role
            <input value={draft.title} onChange={(e) => set('title', e.target.value)} />
          </label>
          <label className="field">
            Company
            <input value={draft.company} onChange={(e) => set('company', e.target.value)} />
          </label>
          <label className="field">
            Job link
            <input type="url" placeholder="https://" value={draft.url} onChange={(e) => set('url', e.target.value)} />
          </label>
          <div className="grid-2">
            <label className="field">
              Status
              <select value={draft.status} onChange={(e) => set('status', e.target.value as ApplicationStatus)}>
                {APPLICATION_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {STATUS_LABELS[status]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Applied on
              <input type="date" value={draft.appliedAt} onChange={(e) => set('appliedAt', e.target.value)} />
            </label>
          </div>
          <label className="field">
            Follow up on
            <input type="date" value={draft.followUpOn} onChange={(e) => set('followUpOn', e.target.value)} />
          </label>
          {!application && !draft.followUpOn && (
            <p className="muted small">Left empty, a follow-up is set a week after you applied.</p>
          )}
          <label className="field">
            Notes
            <textarea
              rows={5}
              maxLength={MAX_APPLICATION_NOTES_CHARS}
              value={draft.notes}
              onChange={(e) => set('notes', e.target.value)}
            />
          </label>
        </form>

        {application?.hasCoverLetter && (
          <section className="panel">
            <h3>Cover letter sent</h3>
            {letter === null ? (
              <button className="secondary compact" onClick={() => void showLetter()}>
                Show the letter
              </button>
            ) : (
              <p className="letter">{letter}</p>
            )}
          </section>
        )}

        {application && (
          <section className="panel">
            {confirmDelete ? (
              <>
                <p>Delete this application from your tracker? This can’t be undone.</p>
                <div className="row">
                  <button className="secondary compact" onClick={() => setConfirmDelete(false)}>
                    Keep it
                  </button>
                  <button className="danger" disabled={busy} onClick={() => void remove()}>
                    Delete
                  </button>
                </div>
              </>
            ) : (
              <button className="quiet danger-text" onClick={() => setConfirmDelete(true)}>
                Delete application
              </button>
            )}
          </section>
        )}
      </main>
      <footer className="editor-foot">
        {error && <p role="status">{error}</p>}
        <div className="row">
          <button className="secondary cancel" onClick={() => onDone(false)}>
            Cancel
          </button>
          <button className="primary save" form="application-form" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </footer>
    </div>
  );
}

interface FollowUpEmailScreenProps {
  application: Application;
  onBack(): void;
  onSignedOut(): void;
}

function FollowUpEmailScreen({ application, onBack, onSignedOut }: FollowUpEmailScreenProps) {
  const [text, setText] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<Problem>('');
  const [copied, setCopied] = useState(false);

  async function write() {
    setWriting(true);
    setError('');
    setCopied(false);
    const reply = await ask('applications.followUpEmail', { applicationId: application.id });
    setWriting(false);
    if (reply.ok) setText(reply.data.text);
    else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply);
  }

  async function copy() {
    if (text === null) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
  }

  return (
    <div className="screen">
      <header className="bar editor-bar">
        <button className="icon back" aria-label="Back to tracker" onClick={onBack}>
          <BackIcon />
        </button>
        <div className="autofill-title">
          <span className="autofill-job">Follow-up email</span>
          <span className="muted small">
            {application.title} · {application.company}
          </span>
        </div>
      </header>
      <main className="content">
        <section className="panel question" aria-labelledby="email-label">
          <span className="question-label" id="email-label">
            A draft for you to check, then send from your own email
          </span>
          <ProblemLine problem={error} />
          {text === null ? (
            <button className="primary" disabled={writing} onClick={() => void write()}>
              {writing ? 'Writing…' : 'Write follow-up email'}
            </button>
          ) : (
            <div className="answer">
              <textarea
                aria-label="Your follow-up email"
                rows={12}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setCopied(false);
                }}
              />
              <button className="primary" onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy email'}
              </button>
              <button className="choice" disabled={writing} onClick={() => void write()}>
                {writing ? 'Writing…' : 'Write again'}
              </button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
