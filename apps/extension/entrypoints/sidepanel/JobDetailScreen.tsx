import type { JobDetail, JobFeedbackAction } from '@job-crawler/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { ask } from '@/lib/ask';
import { fitLabel, jobPlace, joined, postedAgo, sourceLabel } from '@/lib/job-display';
import { shortDay } from '@/lib/tracker';
import { AutofillScreen } from './AutofillScreen';
import { BackIcon, Notice, OpenIcon, SaveIcon } from './parts';

interface JobDetailScreenProps {
  profileId: string;
  jobId: string;
  /** `changed`: the person saved the job, said not for me or applied, so the list behind this is out of date. */
  onBack(changed: boolean): void;
  onSignedOut(): void;
}

export function JobDetailScreen({ profileId, jobId, onBack, onSignedOut }: JobDetailScreenProps) {
  const [job, setJob] = useState<JobDetail | undefined>(undefined);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const changed = useRef(false);
  /** The tab opened for autofill: the assistant shows over this screen while it is set. */
  const [applyTab, setApplyTab] = useState<number | null>(null);

  const load = useCallback(
    () =>
      ask('jobs.get', { profileId, jobId }).then((reply) => {
        if (reply.ok) {
          setError('');
          setJob(reply.data);
        } else if (reply.code === 'signed_out') onSignedOut();
        else setError(reply.message);
      }),
    [profileId, jobId, onSignedOut],
  );

  useEffect(() => {
    void load();
  }, [load]);

  /** Pressing the one already on takes it back, so "not for me" can be undone while the job is open. */
  async function toggle(action: JobFeedbackAction) {
    if (!job) return;
    const next = job.feedback === action ? null : action;
    setBusy(true);
    setError('');
    const reply = await ask('jobs.setFeedback', { profileId, jobId, action: next });
    setBusy(false);
    if (reply.ok) {
      changed.current = true;
      setJob({ ...job, feedback: next });
    } else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply.message);
  }

  /**
   * Asks for the job's site first (Chrome asks only once per site, and only from a click), then opens the job page
   * beside the panel. Without the site, the page still opens, to apply by hand.
   */
  async function openAndAutofill(applyUrl: string) {
    setError('');
    const allowed = await browser.permissions
      .request({ origins: [`${new URL(applyUrl).origin}/*`] })
      .catch(() => false);
    const tab = await browser.tabs.create({ url: applyUrl });
    if (allowed && tab.id !== undefined) setApplyTab(tab.id);
    else setError('Job Crawler can only fill the form once you allow it on that site.');
  }

  const saved = job?.feedback === 'saved';
  const notForMe = job?.feedback === 'not_for_me';

  return (
    <>
      <div className="screen" hidden={applyTab !== null}>
        <header className="bar">
          <button className="icon back" aria-label="Back to jobs" autoFocus onClick={() => onBack(changed.current)}>
            <BackIcon />
          </button>
          {job && (
            <div className="detail-actions">
              <button
                className="icon"
                aria-label="Save job"
                aria-pressed={saved}
                disabled={busy}
                onClick={() => void toggle('saved')}
              >
                <SaveIcon />
              </button>
              <button
                className="secondary compact"
                aria-pressed={notForMe}
                disabled={busy}
                onClick={() => void toggle('not_for_me')}
              >
                Not for me
              </button>
            </div>
          )}
        </header>
        <main className="content detail">
          {!job ? (
            error ? (
              <Notice action={{ label: 'Try again', run: () => void load() }}>{error}</Notice>
            ) : (
              <Notice>Loading job…</Notice>
            )
          ) : (
            <>
              {error && <p role="status">{error}</p>}
              {notForMe && <p role="status">Hidden from your jobs. Press Not for me again to undo.</p>}
              <div className="detail-head">
                <h1>{job.title}</h1>
                <span className="detail-where">{joined(job.company, jobPlace(job.location, job.remote))}</span>
                <span className="detail-source">{joined(sourceLabel(job.source), postedAgo(job.postedAt))}</span>
              </div>

              <section className="panel">
                {job.score === null || job.tier === null ? (
                  <p className="muted">This job hasn’t been scored for your profile yet.</p>
                ) : (
                  <>
                    <div className="fit">
                      <div className="score-ring" data-tier={job.tier}>
                        {job.score}
                      </div>
                      <div className="fit-text">
                        <span className="fit-label">{fitLabel(job.tier)}</span>
                        <span className="muted">How well this job fits your profile, out of 100.</span>
                      </div>
                    </div>
                    {job.reasons.length > 0 && (
                      <ul className="reasons">
                        {job.reasons.map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </section>

              {job.missingKeywords.length > 0 && (
                <section className="panel">
                  <h3>Keywords missing from your CV</h3>
                  <div className="keywords">
                    {job.missingKeywords.map((keyword) => (
                      <span className="keyword" key={keyword}>
                        {keyword}
                      </span>
                    ))}
                  </div>
                  <p className="small muted">Add the ones that are true for you.</p>
                </section>
              )}

              <section className="panel">
                <h3>Role</h3>
                {job.description && <p className="description">{job.description}</p>}
                <a className="read-more" href={job.url} target="_blank" rel="noreferrer">
                  Read full description
                  <OpenIcon size={14} />
                </a>
              </section>
            </>
          )}
        </main>
        {job && (
          <div className="detail-foot">
            {job.appliedOn ? (
              // Applied already: it's in the tracker, and not to be applied for twice.
              <>
                <p className="applied-line" role="status">
                  ✓ Applied {shortDay(job.appliedOn)} · in your tracker
                </p>
                <a className="applied-link" href={job.applyUrl} target="_blank" rel="noreferrer">
                  Open the job page anyway
                  <OpenIcon size={14} />
                </a>
              </>
            ) : (
              <button className="primary" onClick={() => void openAndAutofill(job.applyUrl)}>
                Open job page &amp; autofill
                <OpenIcon />
              </button>
            )}
          </div>
        )}
      </div>
      {job && applyTab !== null && (
        <AutofillScreen
          profileId={profileId}
          job={job}
          tabId={applyTab}
          onBack={() => setApplyTab(null)}
          onApplied={(appliedOn) => {
            changed.current = true;
            setJob({ ...job, appliedOn });
          }}
          onSignedOut={onSignedOut}
        />
      )}
    </>
  );
}
