// The side panel: sign in, then the jobs, profiles, tracker and settings screens from docs/Job Crawler Extension UI.html.
import type { MeResponse, Profile } from '@job-crawler/contracts';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { ask } from '@/lib/ask';
import { JobsScreen } from './JobsScreen';
import { AppHeader, BottomNav, Notice, type Tab, UpgradeContext } from './parts';
import { ProfilesScreen } from './ProfilesScreen';
import { SettingsScreen } from './SettingsScreen';
import { TrackerScreen } from './TrackerScreen';

export function App() {
  const [user, setUser] = useState<MeResponse | null | undefined>(undefined);
  const [note, setNote] = useState('');
  const [agreed, setAgreed] = useState(false);
  const signedOut = useCallback(() => setUser(null), []);

  useEffect(() => {
    void ask('session.get').then((reply) => {
      if (reply.ok) setUser(reply.data);
      else {
        setUser(null);
        setNote(reply.message);
      }
    });
  }, []);

  /** The box is ticked before this runs: someone new agrees as they sign in. */
  async function consent() {
    const reply = await ask('session.consent');
    if (reply.ok) setUser(reply.data);
    else setNote(reply.message);
  }

  async function signIn() {
    setNote('');
    const reply = await ask('session.signIn');
    if (!reply.ok) {
      if (reply.code !== 'cancelled') setNote(reply.message);
    } else if (reply.data.consented) setUser(reply.data);
    else {
      setUser(reply.data);
      await consent();
    }
  }

  async function signOut() {
    await ask('session.signOut');
    setUser(null);
    setNote('');
  }

  if (user === undefined) return null;
  if (!user) {
    return (
      <Welcome>
        <Agreement agreed={agreed} onAgreed={setAgreed} />
        <button className="primary" disabled={!agreed} onClick={() => void signIn()}>
          Sign in with Google
        </button>
        {note && <p role="status">{note}</p>}
      </Welcome>
    );
  }
  // Signed in before agreeing, or the policy has changed since: nothing else works until they agree.
  if (!user.consented) {
    return (
      <Welcome>
        <p className="muted small">Signed in as {user.email}</p>
        <Agreement agreed={agreed} onAgreed={setAgreed} />
        <button className="primary" disabled={!agreed} onClick={() => void consent()}>
          Continue
        </button>
        <button className="quiet" onClick={() => void signOut()}>
          Sign out
        </button>
        {note && <p role="status">{note}</p>}
      </Welcome>
    );
  }
  return <SignedIn email={user.email} onSignOut={() => void signOut()} onSignedOut={signedOut} />;
}

function Welcome({ children }: { children: ReactNode }) {
  return (
    <main className="sign-in">
      <div className="welcome">
        <img src="/icon/128.png" width="64" height="64" alt="" />
        <h1 className="wordmark">Job Crawler</h1>
        <p className="muted">Find jobs that fit your CV, fill in applications faster, and track every one.</p>
      </div>
      <div className="sign-in-card">{children}</div>
    </main>
  );
}

const PRIVACY_POLICY_URL = new URL('/privacy', import.meta.env.WXT_SITE_URL).toString();
const TERMS_URL = new URL('/terms', import.meta.env.WXT_SITE_URL).toString();

/** The consent POPIA asks for: the policy (which explains the AI that runs outside South Africa), and the terms. */
function Agreement({ agreed, onAgreed }: { agreed: boolean; onAgreed(agreed: boolean): void }) {
  return (
    <label className="agreement">
      <input type="checkbox" checked={agreed} onChange={(e) => onAgreed(e.target.checked)} />
      <span>
        I agree to the{' '}
        <a href={PRIVACY_POLICY_URL} target="_blank" rel="noreferrer">
          privacy policy
        </a>{' '}
        and{' '}
        <a href={TERMS_URL} target="_blank" rel="noreferrer">
          terms of service
        </a>
        .
      </span>
    </label>
  );
}

interface SignedInProps {
  email: string;
  onSignOut(): void;
  onSignedOut(): void;
}

function SignedIn({ email, onSignOut, onSignedOut }: SignedInProps) {
  const [profiles, setProfiles] = useState<Profile[] | undefined>(undefined);
  const [error, setError] = useState('');
  // Set on the first load: jobs when there is a profile to rank them against, profiles when there isn't.
  const [tab, setTab] = useState<Tab | null>(null);
  // Settings opened from an Upgrade link, so it shows the plan first.
  const [toPlan, setToPlan] = useState(false);
  const upgrade = useCallback(() => {
    setToPlan(true);
    setTab('settings');
  }, []);

  const load = useCallback(
    () =>
      ask('profiles.list').then((reply) => {
        if (reply.ok) {
          setError('');
          setProfiles(reply.data.profiles);
          setTab((shown) => shown ?? (reply.data.profiles.length ? 'jobs' : 'profiles'));
        } else if (reply.code === 'signed_out') onSignedOut();
        else setError(reply.message);
      }),
    [onSignedOut],
  );

  useEffect(() => {
    void load();
  }, [load]);
  const footer = (
    <BottomNav
      tab={tab ?? 'jobs'}
      onTab={(chosen) => {
        setToPlan(false);
        setTab(chosen);
      }}
    />
  );

  /** The tab's screen, or loading while the profiles come in. */
  const screen = (): ReactNode => {
    if (!profiles || !tab) {
      return (
        <div className="screen">
          <AppHeader />
          <main className="content">
            {error ? (
              <Notice action={{ label: 'Try again', run: () => void load() }}>{error}</Notice>
            ) : (
              <Notice>Loading…</Notice>
            )}
          </main>
          {footer}
        </div>
      );
    }

    if (tab === 'settings') {
      return (
        <SettingsScreen email={email} footer={footer} toPlan={toPlan} onSignOut={onSignOut} onSignedOut={onSignedOut} />
      );
    }
    if (tab === 'tracker') return <TrackerScreen footer={footer} onSignedOut={onSignedOut} />;
    if (tab === 'profiles') {
      return <ProfilesScreen profiles={profiles} reload={load} footer={footer} onSignedOut={onSignedOut} />;
    }

    const active = profiles.find((profile) => profile.isActive) ?? profiles[0];
    if (active) {
      return <JobsScreen key={active.id} profile={active} footer={footer} onSignedOut={onSignedOut} />;
    }
    return (
      <div className="screen">
        <AppHeader />
        <main className="content">
          <Notice title="No profile yet" action={{ label: 'Add a profile', run: () => setTab('profiles') }}>
            Jobs are ranked against your profile, so they’ll show here once you have one.
          </Notice>
        </main>
        {footer}
      </div>
    );
  };

  // Any screen's Upgrade link opens Settings at the plan.
  return <UpgradeContext.Provider value={upgrade}>{screen()}</UpgradeContext.Provider>;
}
