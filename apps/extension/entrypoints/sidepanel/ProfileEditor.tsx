// "Edit profile": review what the CV gave, fill what it didn't, save. Board 3 of docs/Job Crawler Extension UI.html.
// Saving embeds the profile again; a new profile's first ranking follows its first embedding (apps/worker).
import type { CoreField, EducationEntry, ExperienceEntry, Profile, ProfileData } from '@job-crawler/contracts';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ask } from '@/lib/ask';
import { joined } from '@/lib/job-display';
import {
  cleanProfileData,
  dateRange,
  fieldValue,
  filledLine,
  isReading,
  NOTICE_PERIODS,
  splitList,
} from '@/lib/profile-display';
import { AlertIcon, BackIcon, Notice, SparkleIcon } from './parts';

/** How often to look again while the CV is being read. */
const POLL_MS = 2000;

type EntryKind = 'experience' | 'education';
const BLANK: { experience: ExperienceEntry; education: EducationEntry } = {
  experience: { title: '', company: '', location: '', startDate: '', endDate: '', description: '' },
  education: { institution: '', qualification: '', startDate: '', endDate: '' },
};

interface ProfileEditorProps {
  profileId: string;
  onBack(): void;
  onSignedOut(): void;
}

export function ProfileEditor({ profileId, onBack, onSignedOut }: ProfileEditorProps) {
  const [profile, setProfile] = useState<Profile | undefined>(undefined);
  const [draft, setDraft] = useState<ProfileData | undefined>(undefined);
  // Typed as text so commas can be typed; split on save.
  const [allowedText, setAllowedText] = useState('');
  const [openEntry, setOpenEntry] = useState<{ kind: EntryKind; index: number } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const drafted = useRef(false);

  const load = useCallback(
    () =>
      ask('profiles.get', { profileId }).then((reply) => {
        if (!reply.ok) {
          if (reply.code === 'signed_out') onSignedOut();
          else setLoadError(reply.message);
          return;
        }
        setLoadError('');
        setProfile(reply.data);
        // The draft starts from the profile once the CV has been read, and is the person's from then on.
        if (!drafted.current && !isReading(reply.data)) {
          drafted.current = true;
          setDraft(reply.data.data);
          setAllowedText(reply.data.data.preferences.allowedToWorkIn.join(', '));
        }
      }),
    [profileId, onSignedOut],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!profile || !isReading(profile)) return;
    const timer = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(timer);
  }, [profile, load]);

  /** Flagged when the CV was read (or the profile last saved), and not changed since. */
  const needsYou = (field: CoreField) =>
    !!profile &&
    !!draft &&
    profile.missing.includes(field) &&
    JSON.stringify(fieldValue(draft, field)) === JSON.stringify(fieldValue(profile.data, field));

  const update = (change: (data: ProfileData) => ProfileData) => setDraft((data) => data && change(data));
  const setBasic = (key: keyof ProfileData['basics'], value: string) =>
    update((data) => ({ ...data, basics: { ...data.basics, [key]: value } }));
  const setPreference = (key: 'expectedSalary' | 'noticePeriod', value: string) =>
    update((data) => ({ ...data, preferences: { ...data.preferences, [key]: value } }));
  const setList = (key: 'roles' | 'skills', values: string[]) => update((data) => ({ ...data, [key]: values }));

  function setEntry(kind: EntryKind, index: number, key: string, value: string) {
    update((data) => ({
      ...data,
      [kind]: data[kind].map((entry, i) => (i === index ? { ...entry, [key]: value } : entry)),
    }));
  }

  function addEntry(kind: EntryKind) {
    if (!draft) return;
    setOpenEntry({ kind, index: draft[kind].length });
    update((data) => ({ ...data, [kind]: [...data[kind], BLANK[kind]] }));
  }

  function removeEntry(kind: EntryKind, index: number) {
    setOpenEntry(null);
    update((data) => ({ ...data, [kind]: data[kind].filter((_, i) => i !== index) }));
  }

  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError('');
    const data = cleanProfileData({
      ...draft,
      preferences: { ...draft.preferences, allowedToWorkIn: splitList(allowedText) },
    });
    const reply = await ask('profiles.update', { profileId, data });
    setBusy(false);
    if (reply.ok) onBack();
    else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply.message);
  }

  async function remove() {
    setBusy(true);
    setError('');
    const reply = await ask('profiles.delete', { profileId });
    setBusy(false);
    if (reply.ok) onBack();
    else if (reply.code === 'signed_out') onSignedOut();
    else setError(reply.message);
  }

  const reading = profile ? isReading(profile) : false;
  const preferencesNeedYou =
    needsYou('preferences.expectedSalary') ||
    needsYou('preferences.noticePeriod') ||
    needsYou('preferences.allowedToWorkIn');

  return (
    <div className="screen">
      <header className="bar editor-bar">
        <button className="icon back" aria-label="Back to profiles" onClick={onBack}>
          <BackIcon />
        </button>
        <div className="editor-title">
          <span className="editor-heading">Edit profile</span>
          {profile && <span className="small">{profile.name}</span>}
        </div>
      </header>
      <main className="content editor">
        {loadError ? (
          <Notice action={{ label: 'Try again', run: () => void load() }}>{loadError}</Notice>
        ) : !profile ? (
          <Notice>Loading…</Notice>
        ) : reading ? (
          <Notice title="Reading your CV…">
            This usually takes under a minute. You can leave this screen; it carries on without you.
          </Notice>
        ) : (
          draft && (
            <>
              <Banner profile={profile} />
              <section className="panel">
                <h3>Basics</h3>
                <div className="grid-2">
                  <TextField
                    label="Full name"
                    value={draft.basics.fullName}
                    flagged={needsYou('basics.fullName')}
                    onChange={(v) => setBasic('fullName', v)}
                  />
                  <TextField
                    label="Location"
                    value={draft.basics.location}
                    flagged={needsYou('basics.location')}
                    onChange={(v) => setBasic('location', v)}
                  />
                  <TextField
                    label="Email"
                    type="email"
                    value={draft.basics.email}
                    flagged={needsYou('basics.email')}
                    onChange={(v) => setBasic('email', v)}
                  />
                  <TextField
                    label="Phone"
                    type="tel"
                    value={draft.basics.phone}
                    flagged={needsYou('basics.phone')}
                    onChange={(v) => setBasic('phone', v)}
                  />
                  <TextField
                    label="LinkedIn"
                    type="url"
                    value={draft.basics.linkedinUrl}
                    onChange={(v) => setBasic('linkedinUrl', v)}
                  />
                  <TextField
                    label="Website"
                    type="url"
                    value={draft.basics.websiteUrl}
                    onChange={(v) => setBasic('websiteUrl', v)}
                  />
                </div>
                <TextArea label="Summary" value={draft.basics.summary} onChange={(v) => setBasic('summary', v)} />
              </section>

              <section className="panel">
                <h3>Target roles &amp; skills</h3>
                <Chips
                  kind="role"
                  label="role"
                  values={draft.roles}
                  flagged={needsYou('roles')}
                  onChange={(v) => setList('roles', v)}
                />
                <Chips
                  kind="skill"
                  label="skill"
                  values={draft.skills}
                  flagged={needsYou('skills')}
                  onChange={(v) => setList('skills', v)}
                />
              </section>

              <Entries
                title="Experience"
                kind="experience"
                flagged={needsYou('experience')}
                empty="Add the jobs you’ve had."
                rows={draft.experience.map((e) => ({
                  heading: e.title || 'New job',
                  sub: joined(e.company ?? '', dateRange(e.startDate, e.endDate) ?? '', e.location ?? ''),
                }))}
                open={openEntry?.kind === 'experience' ? openEntry.index : null}
                onOpen={(index) => setOpenEntry(index === null ? null : { kind: 'experience', index })}
                onAdd={() => addEntry('experience')}
                onRemove={(index) => removeEntry('experience', index)}
                form={(index) => {
                  const entry = draft.experience[index]!;
                  const set = (key: keyof ExperienceEntry) => (v: string) => setEntry('experience', index, key, v);
                  return (
                    <>
                      <TextField label="Job title" value={entry.title} onChange={set('title')} />
                      <div className="grid-2">
                        <TextField label="Company" value={entry.company} onChange={set('company')} />
                        <TextField label="Location" value={entry.location} onChange={set('location')} />
                        <TextField
                          label="Started"
                          placeholder="2020 or 2020-03"
                          value={entry.startDate}
                          onChange={set('startDate')}
                        />
                        <TextField
                          label="Ended"
                          placeholder="Blank if current"
                          value={entry.endDate}
                          onChange={set('endDate')}
                        />
                      </div>
                      <TextArea label="What you did" value={entry.description} onChange={set('description')} />
                    </>
                  );
                }}
              />

              <Entries
                title="Education"
                kind="education"
                flagged={needsYou('education')}
                empty="Add your qualifications."
                rows={draft.education.map((e) => ({
                  heading: e.qualification || 'New qualification',
                  sub: joined(e.institution ?? '', dateRange(e.startDate, e.endDate) ?? ''),
                }))}
                open={openEntry?.kind === 'education' ? openEntry.index : null}
                onOpen={(index) => setOpenEntry(index === null ? null : { kind: 'education', index })}
                onAdd={() => addEntry('education')}
                onRemove={(index) => removeEntry('education', index)}
                form={(index) => {
                  const entry = draft.education[index]!;
                  const set = (key: keyof EducationEntry) => (v: string) => setEntry('education', index, key, v);
                  return (
                    <>
                      <TextField label="Qualification" value={entry.qualification} onChange={set('qualification')} />
                      <TextField label="Institution" value={entry.institution} onChange={set('institution')} />
                      <div className="grid-2">
                        <TextField
                          label="Started"
                          placeholder="2012"
                          value={entry.startDate}
                          onChange={set('startDate')}
                        />
                        <TextField
                          label="Finished"
                          placeholder="Blank if studying"
                          value={entry.endDate}
                          onChange={set('endDate')}
                        />
                      </div>
                    </>
                  );
                }}
              />

              <section className="panel" data-warn={preferencesNeedYou || undefined}>
                {preferencesNeedYou ? (
                  <div className="warn-title">
                    <AlertIcon />
                    <h3>Needs your input</h3>
                  </div>
                ) : (
                  <h3>Preferences</h3>
                )}
                <TextField
                  label="Expected salary (monthly)"
                  placeholder="e.g. R 65 000 or US$ 4 000"
                  value={draft.preferences.expectedSalary}
                  flagged={needsYou('preferences.expectedSalary')}
                  onChange={(v) => setPreference('expectedSalary', v)}
                />
                <div className="grid-2">
                  <label className="field" data-flagged={needsYou('preferences.noticePeriod') || undefined}>
                    Notice period
                    <select
                      value={draft.preferences.noticePeriod ?? ''}
                      onChange={(event) => setPreference('noticePeriod', event.target.value)}
                    >
                      <option value="">Choose…</option>
                      {[
                        ...NOTICE_PERIODS,
                        // What the CV said, when it isn't one of these.
                        ...(draft.preferences.noticePeriod && !NOTICE_PERIODS.includes(draft.preferences.noticePeriod)
                          ? [draft.preferences.noticePeriod]
                          : []),
                      ].map((period) => (
                        <option key={period}>{period}</option>
                      ))}
                    </select>
                  </label>
                  <TextField
                    label="Allowed to work in"
                    placeholder="Countries"
                    value={allowedText}
                    flagged={needsYou('preferences.allowedToWorkIn')}
                    onChange={setAllowedText}
                  />
                </div>
              </section>

              <div className="delete-profile">
                {confirmDelete ? (
                  <>
                    <p>Delete this profile, its CV and its ranked jobs? This can’t be undone.</p>
                    <div className="row">
                      <button className="secondary compact" onClick={() => setConfirmDelete(false)}>
                        Keep it
                      </button>
                      <button className="danger" disabled={busy} onClick={() => void remove()}>
                        Delete profile
                      </button>
                    </div>
                  </>
                ) : (
                  <button className="quiet danger-text" onClick={() => setConfirmDelete(true)}>
                    Delete profile
                  </button>
                )}
              </div>
            </>
          )
        )}
      </main>
      {draft && !reading && (
        <div className="editor-foot">
          {error && <p role="status">{error}</p>}
          <div className="row">
            <button className="secondary cancel" onClick={onBack}>
              Cancel
            </button>
            <button className="primary save" disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Banner({ profile }: { profile: Profile }) {
  if (profile.parseStatus === 'failed') {
    return (
      <div className="banner" data-kind="warn" role="status">
        <AlertIcon />
        <span>
          Your CV couldn’t be read. {profile.parseError} You can fill in the profile yourself, or delete it and try
          again.
        </span>
      </div>
    );
  }
  if (!profile.cvFileName) return null;
  const { filled, from } = filledLine(profile);
  const need = profile.missing.length;
  return (
    <div className="banner">
      <SparkleIcon size={18} />
      <span>
        {filled} key fields filled from <strong>{from}</strong>.{' '}
        {need ? `${need} ${need === 1 ? 'needs' : 'need'} you.` : 'Nothing needs you.'}
      </span>
    </div>
  );
}

interface TextFieldProps {
  label: string;
  value: string | null;
  onChange(value: string): void;
  flagged?: boolean;
  type?: string;
  placeholder?: string;
}

function TextField({ label, value, onChange, flagged, type = 'text', placeholder }: TextFieldProps) {
  return (
    <label className="field" data-flagged={flagged || undefined}>
      {label}
      <input
        type={type}
        value={value ?? ''}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function TextArea({ label, value, onChange }: { label: string; value: string | null; onChange(v: string): void }) {
  return (
    <label className="field">
      {label}
      <textarea rows={4} value={value ?? ''} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

interface ChipsProps {
  kind: 'role' | 'skill';
  label: string;
  values: string[];
  flagged: boolean;
  onChange(values: string[]): void;
}

/** Roles (dark) or skills (light), each removable, with "+ Add" turning into a box to type one. */
function Chips({ kind, label, values, flagged, onChange }: ChipsProps) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');

  function add() {
    const value = text.trim();
    if (value && !values.some((v) => v.toLowerCase() === value.toLowerCase())) onChange([...values, value]);
    setText('');
  }

  return (
    <div className="chip-group">
      <ul className="chips">
        {values.map((value) => (
          <li key={value} className="chip" data-kind={kind}>
            {value}
            <button
              className="chip-remove"
              aria-label={`Remove ${value}`}
              onClick={() => onChange(values.filter((v) => v !== value))}
            >
              ×
            </button>
          </li>
        ))}
        <li>
          {adding ? (
            <input
              className="chip-input"
              autoFocus
              aria-label={`Add a ${label}`}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') add();
                if (event.key === 'Escape') {
                  setText('');
                  setAdding(false);
                }
              }}
              onBlur={() => {
                add();
                setAdding(false);
              }}
            />
          ) : (
            <button className="chip-add" onClick={() => setAdding(true)}>
              + Add {label}
            </button>
          )}
        </li>
      </ul>
      {flagged && <p className="needs-you">Needs you: add at least one {label}.</p>}
    </div>
  );
}

interface EntriesProps {
  title: string;
  kind: EntryKind;
  flagged: boolean;
  empty: string;
  rows: { heading: string; sub: string }[];
  open: number | null;
  onOpen(index: number | null): void;
  onAdd(): void;
  onRemove(index: number): void;
  form(index: number): ReactNode;
}

/** Experience or education: one line each, opened to edit. */
function Entries({ title, kind, flagged, empty, rows, open, onOpen, onAdd, onRemove, form }: EntriesProps) {
  return (
    <section className="panel" aria-label={title}>
      <div className="panel-head">
        <h3>{title}</h3>
        <button className="quiet add" aria-label={`Add ${kind}`} onClick={onAdd}>
          + Add
        </button>
      </div>
      {rows.length === 0 && (
        <p className={flagged ? 'needs-you' : 'small'}>{flagged ? `Needs you: ${empty}` : empty}</p>
      )}
      <ul className="entries">
        {rows.map((row, index) => (
          <li key={index} className="entry">
            {open === index ? (
              <div className="entry-form">
                {form(index)}
                <div className="row">
                  <button className="quiet danger-text" onClick={() => onRemove(index)}>
                    Remove
                  </button>
                  <button className="secondary compact" onClick={() => onOpen(null)}>
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <button className="entry-row" onClick={() => onOpen(index)}>
                <span className="entry-heading">{row.heading}</span>
                {row.sub && <span className="entry-sub">{row.sub}</span>}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
