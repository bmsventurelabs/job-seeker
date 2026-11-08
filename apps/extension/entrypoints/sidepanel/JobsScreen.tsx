import { JOB_LIST_FILTERS, type JobList, type JobSummary, type Profile } from '@job-seeker/contracts';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ask } from '@/lib/ask';
import { jobPlace, joined, postedAgo, sourceLabel } from '@/lib/job-display';
import { JobDetailScreen } from './JobDetailScreen';
import { AppHeader, Notice, RefreshIcon } from './parts';

type Filter = (typeof JOB_LIST_FILTERS)[number];

const PAGE_SIZE = 50;
const FILTER_LABELS: Record<Filter, string> = { all: 'All', high: 'High fit', saved: 'Saved' };
const NOTHING_HERE: Record<Filter, { title: string; body: string }> = {
  all: { title: 'No jobs yet', body: 'Your jobs show here once they’ve been ranked, which happens within a day.' },
  high: { title: 'No high-fit jobs yet', body: 'Jobs scoring 70 or more show here.' },
  saved: { title: 'No saved jobs yet', body: 'Open a job and save it to keep it here.' },
};

interface JobsScreenProps {
  profile: Profile;
  /** The account row and navigation, at the foot of the list. */
  footer: ReactNode;
  onSignedOut(): void;
}

/** The ranked list, best fit first, and the job open on top of it. The list stays mounted so it keeps its place. */
export function JobsScreen({ profile, footer, onSignedOut }: JobsScreenProps) {
  const [filter, setFilter] = useState<Filter>('all');
  const [list, setList] = useState<JobList | undefined>(undefined);
  const [loading, setLoading] = useState<'page' | 'more' | null>('page');
  const [error, setError] = useState('');
  const [openJobId, setOpenJobId] = useState<string | null>(null);

  // Only the answer to the latest request counts: an older one is for a tab no longer showing.
  const latest = useRef(0);
  const scroller = useRef<HTMLElement>(null);
  const scrollTop = useRef(0);
  const opener = useRef<HTMLElement | null>(null);

  const load = useCallback(
    (chosen: Filter, offset = 0) => {
      const request = ++latest.current;
      return ask('jobs.list', { profileId: profile.id, filter: chosen, limit: PAGE_SIZE, offset }).then((reply) => {
        if (request !== latest.current) return;
        setLoading(null);
        if (reply.ok) {
          setError('');
          setList((shown) => {
            if (!offset || !shown) return reply.data;
            // A ranking between two pages can move a job onto the next one.
            const have = new Set(shown.jobs.map((job) => job.id));
            return {
              counts: reply.data.counts,
              jobs: [...shown.jobs, ...reply.data.jobs.filter((job) => !have.has(job.id))],
            };
          });
        } else if (reply.code === 'signed_out') onSignedOut();
        else setError(reply.message);
      });
    },
    [profile.id, onSignedOut],
  );

  useEffect(() => {
    void load('all');
  }, [load]);

  function reload(chosen: Filter) {
    setFilter(chosen);
    setLoading('page');
    setError('');
    void load(chosen);
  }

  function showMore() {
    setLoading('more');
    void load(filter, list?.jobs.length ?? 0);
  }

  function open(jobId: string, event: MouseEvent<HTMLElement>) {
    opener.current = event.currentTarget;
    scrollTop.current = scroller.current?.scrollTop ?? 0;
    setOpenJobId(jobId);
  }

  function close(changed: boolean) {
    setOpenJobId(null);
    // Saved and not-for-me change the counts and can take the job off this list.
    if (changed) reload(filter);
  }

  useLayoutEffect(() => {
    if (openJobId || !scroller.current) return;
    scroller.current.scrollTop = scrollTop.current;
    opener.current?.focus({ preventScroll: true });
  }, [openJobId]);

  const jobs = list?.jobs ?? [];
  const counts = list?.counts;
  const total = counts?.[filter] ?? 0;

  return (
    <>
      <div className="screen" hidden={openJobId !== null}>
        <AppHeader>
          <span className="profile-chip">{profile.name}</span>
        </AppHeader>
        <div className="filters">
          <div className="filter-row">
            {JOB_LIST_FILTERS.map((id) => (
              <button key={id} className="filter" aria-pressed={filter === id} onClick={() => reload(id)}>
                {FILTER_LABELS[id]}
                {counts ? ` ${counts[id]}` : ''}
              </button>
            ))}
            <button className="icon refresh" aria-label="Refresh jobs" onClick={() => reload(filter)}>
              <RefreshIcon />
            </button>
          </div>
          {counts && (
            <span className="summary">
              {counts.all} {counts.all === 1 ? 'job' : 'jobs'} · best fit first
            </span>
          )}
        </div>
        <main className="content" ref={scroller}>
          {loading === 'page' ? (
            <Notice>Loading jobs…</Notice>
          ) : error && !jobs.length ? (
            <Notice action={{ label: 'Try again', run: () => reload(filter) }}>{error}</Notice>
          ) : !jobs.length ? (
            <Notice title={NOTHING_HERE[filter].title}>{NOTHING_HERE[filter].body}</Notice>
          ) : (
            <>
              <ul className="job-list">
                {jobs.map((job) => (
                  <li key={job.id}>
                    <JobCard job={job} onOpen={(event) => open(job.id, event)} />
                  </li>
                ))}
              </ul>
              {error && <p role="status">{error}</p>}
              {jobs.length < total && (
                <button className="secondary" disabled={loading === 'more'} onClick={showMore}>
                  {loading === 'more' ? 'Loading…' : 'Show more'}
                </button>
              )}
            </>
          )}
        </main>
        {footer}
      </div>
      {openJobId && (
        <JobDetailScreen profileId={profile.id} jobId={openJobId} onBack={close} onSignedOut={onSignedOut} />
      )}
    </>
  );
}

function JobCard({ job, onOpen }: { job: JobSummary; onOpen(event: MouseEvent<HTMLElement>): void }) {
  return (
    <button className="job-card" onClick={onOpen}>
      <span className="score-box" data-tier={job.tier}>
        <span className="score-number">{job.score}</span>
        <span className="score-tier">{job.tier}</span>
      </span>
      <span className="job-text">
        <span className="job-title">{job.title}</span>
        <span className="job-where">{joined(job.company, jobPlace(job.location, job.remote))}</span>
        {job.reason && <span className="job-reason">{job.reason}</span>}
        <span className="job-meta">
          <span className="source">{sourceLabel(job.source)}</span>
          <span className="posted">{postedAgo(job.postedAt)}</span>
        </span>
      </span>
    </button>
  );
}
