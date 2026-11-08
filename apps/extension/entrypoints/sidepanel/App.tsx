// The side panel: sign in, then the jobs and profile screens. The tracker and settings screens from
// docs/Job Seeker Extension UI.html come in Phase 4; until then the account row stands in for Settings.
import type { MeResponse, Profile } from '@job-seeker/contracts';
import { useCallback, useEffect, useState } from 'react';
import { ask } from '@/lib/ask';
import { JobsScreen } from './JobsScreen';
import { AccountRow, AppHeader, BottomNav, Logo, Notice, type Tab } from './parts';
import { ProfilesScreen } from './ProfilesScreen';

export function App() {
  const [user, setUser] = useState<MeResponse | null | undefined>(undefined);
  const [note, setNote] = useState('');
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

  async function signIn() {
    setNote('');
    const reply = await ask('session.signIn');
    if (reply.ok) setUser(reply.data);
    else if (reply.code !== 'cancelled') setNote(reply.message);
  }

  async function signOut() {
    await ask('session.signOut');
    setUser(null);
    setNote('');
  }

  if (user === undefined) return null;
  if (!user) {
    return (
      <main className="sign-in">
        <div className="brand">
          <Logo />
          <span className="wordmark">Job Seeker</span>
        </div>
        <button className="primary" onClick={() => void signIn()}>
          Sign in with Google
        </button>
        {note && <p role="status">{note}</p>}
      </main>
    );
  }
  return <SignedIn email={user.email} onSignOut={() => void signOut()} onSignedOut={signedOut} />;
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
    <>
      <AccountRow email={email} onSignOut={onSignOut} />
      <BottomNav tab={tab ?? 'jobs'} onTab={setTab} />
    </>
  );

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
}
