// "Your profiles": the list, a new profile from a CV, and the editor open on top. Board 2 of
// docs/Job Crawler Extension UI.html.
import { CV_EXTENSIONS, MAX_CV_TEXT_CHARS, type Profile } from '@job-crawler/contracts';
import { type DragEvent, type ReactNode, useEffect, useState } from 'react';
import { ask } from '@/lib/ask';
import { joined } from '@/lib/job-display';
import { checkCvFile, completeness, cvSource, isReading, needCount } from '@/lib/profile-display';
import { AppHeader, LinkIcon, PasteIcon, type Problem, ProblemLine, SparkleIcon, UploadIcon } from './parts';
import { ProfileEditor } from './ProfileEditor';

/** How often the list looks again while a CV is being read. */
const POLL_MS = 3000;

interface ProfilesScreenProps {
  profiles: Profile[];
  reload(): Promise<void>;
  /** The account row and navigation. */
  footer: ReactNode;
  onSignedOut(): void;
}

export function ProfilesScreen({ profiles, reload, footer, onSignedOut }: ProfilesScreenProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const reading = profiles.some(isReading);

  useEffect(() => {
    if (!reading || openId) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [reading, openId, reload]);

  async function makeActive(profileId: string) {
    setError('');
    const reply = await ask('profiles.activate', { profileId });
    if (reply.ok) await reload();
    else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply.message);
  }

  function closeEditor() {
    setOpenId(null);
    void reload();
  }

  if (openId) return <ProfileEditor profileId={openId} onBack={closeEditor} onSignedOut={onSignedOut} />;

  return (
    <div className="screen">
      <AppHeader />
      <main className="content profiles">
        <div className="page-head">
          <h1>Your profiles</h1>
          <p className="muted">Create and manage job specific profiles</p>
        </div>
        {error && <p role="status">{error}</p>}
        {profiles.length > 0 && (
          <ul className="profile-list">
            {profiles.map((profile) => (
              <li key={profile.id}>
                <ProfileCard
                  profile={profile}
                  onOpen={() => setOpenId(profile.id)}
                  onMakeActive={() => void makeActive(profile.id)}
                />
              </li>
            ))}
          </ul>
        )}
        <NewProfile onCreated={setOpenId} onSignedOut={onSignedOut} />
      </main>
      {footer}
    </div>
  );
}

function ProfileCard({ profile, onOpen, onMakeActive }: { profile: Profile; onOpen(): void; onMakeActive(): void }) {
  const reading = isReading(profile);
  const percent = completeness(profile);
  const badge = reading
    ? { text: 'Reading CV…', kind: 'reading' }
    : profile.parseStatus === 'failed'
      ? { text: 'CV not read', kind: 'warn' }
      : profile.isActive
        ? { text: 'Active', kind: 'active' }
        : profile.missing.length
          ? { text: needCount(profile.missing.length), kind: 'warn' }
          : null;
  const sub = joined(cvSource(profile.cvFileName) ?? '', profile.data.basics.location ?? '');
  return (
    <div className="profile-card" data-active={profile.isActive || undefined}>
      <button className="profile-open" onClick={onOpen}>
        <span className="profile-top">
          <span className="profile-name">{profile.name}</span>
          {badge && (
            <span className="badge" data-kind={badge.kind}>
              {badge.text}
            </span>
          )}
        </span>
        {sub && <span className="profile-sub">{sub}</span>}
        {!reading && (
          <span className="progress" data-complete={profile.missing.length === 0 || undefined}>
            <span className="progress-track">
              <span className="progress-bar" style={{ width: `${percent}%` }} />
            </span>
            <span className="progress-label">{percent}% complete</span>
          </span>
        )}
      </button>
      {!profile.isActive && (
        <button className="quiet make-active" onClick={onMakeActive}>
          Make active
        </button>
      )}
    </div>
  );
}

type Source = 'upload' | 'linkedin' | 'paste';

const SOURCES: { id: Source; label: string; icon: ReactNode }[] = [
  { id: 'upload', label: 'Upload CV', icon: <UploadIcon /> },
  { id: 'linkedin', label: 'LinkedIn PDF', icon: <LinkIcon /> },
  { id: 'paste', label: 'Paste text', icon: <PasteIcon /> },
];

/** A name, then a CV from a file or pasted text. The CV goes straight to the bucket; the worker reads it. */
function NewProfile({ onCreated, onSignedOut }: { onCreated(profileId: string): void; onSignedOut(): void }) {
  const [name, setName] = useState('');
  const [source, setSource] = useState<Source>('upload');
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem>('');

  const ready = name.trim() !== '' && (source === 'paste' ? text.trim() !== '' : file !== null);

  function choose(chosen: File | undefined) {
    if (!chosen) return;
    const problem = checkCvFile(chosen);
    setError(problem ?? '');
    setFile(problem ? null : chosen);
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    choose(event.dataTransfer.files[0]);
  }

  /** Sends the CV; a message for the person when it fails. */
  async function sendCv(profileId: string): Promise<string | null> {
    if (source === 'paste') {
      const reply = await ask('profiles.cvText', { profileId, text });
      return reply.ok ? null : reply.message;
    }
    const upload = await ask('profiles.cvUploadUrl', { profileId, fileName: file!.name, size: file!.size });
    if (!upload.ok) return upload.message;
    const put = await fetch(upload.data.url, {
      method: 'PUT',
      headers: { 'content-type': upload.data.contentType },
      body: file,
    }).catch(() => null);
    if (!put?.ok) return 'The upload didn’t go through. Check your connection and try again.';
    const done = await ask('profiles.cvUploaded', { profileId, fileName: file!.name });
    return done.ok ? null : done.message;
  }

  async function submit() {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    const created = await ask('profiles.create', { name: name.trim() });
    if (!created.ok) {
      setBusy(false);
      if (created.code === 'signed_out') onSignedOut();
      else setError(created);
      return;
    }
    const problem = await sendCv(created.data.id);
    if (problem) {
      // Nothing to show for it, so it doesn't stay in the list.
      await ask('profiles.delete', { profileId: created.data.id });
      setBusy(false);
      setError(problem);
      return;
    }
    onCreated(created.data.id);
  }

  return (
    <section className="panel new-profile" aria-labelledby="new-profile-title">
      <h3 id="new-profile-title">New profile</h3>
      <label className="field">
        Profile name
        <input
          value={name}
          maxLength={100}
          placeholder="e.g. Accountant"
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <div className="source-tabs" role="group" aria-label="Where the CV comes from">
        {SOURCES.map(({ id, label, icon }) => (
          <button key={id} className="source-tab" aria-pressed={source === id} onClick={() => setSource(id)}>
            {icon}
            {label}
          </button>
        ))}
      </div>
      {source === 'paste' ? (
        <label className="field">
          Your CV as text
          <textarea
            rows={8}
            value={text}
            maxLength={MAX_CV_TEXT_CHARS}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
      ) : (
        <>
          {source === 'linkedin' && (
            <p className="small">On LinkedIn, open your profile, choose More, then Save to PDF. Add that file here.</p>
          )}
          <label className="drop" onDragOver={(event) => event.preventDefault()} onDrop={drop}>
            <span className="drop-title">{file ? file.name : 'Drop your CV here or browse'}</span>
            <span className="small">{file ? 'Choose another file' : 'PDF, DOCX, DOC or TXT'}</span>
            <input
              type="file"
              className="visually-hidden"
              accept={source === 'linkedin' ? '.pdf' : CV_EXTENSIONS.join(',')}
              onChange={(event) => choose(event.target.files?.[0])}
            />
          </label>
        </>
      )}
      <ProblemLine problem={error} />
      <button className="primary" disabled={!ready || busy} onClick={() => void submit()}>
        <SparkleIcon />
        {busy ? 'Sending…' : 'Parse with AI'}
      </button>
    </section>
  );
}
