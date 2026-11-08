// The side panel: sign in, then the jobs screens for the active profile. Profile, tracker and settings screens from
// docs/Job Seeker Extension UI.html aren't built yet, so until then the account row stands in for Settings.
import type { MeResponse, Profile } from '@job-seeker/contracts';
import { useCallback, useEffect, useState } from 'react';
import { ask } from '@/lib/ask';
import { JobsScreen } from './JobsScreen';
import { AccountRow, AppHeader, Logo, Notice } from './parts';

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

  const load = useCallback(
    () =>
      ask('profiles.list').then((reply) => {
        if (reply.ok) {
          setError('');
          setProfiles(reply.data.profiles);
        } else if (reply.code === 'signed_out') onSignedOut();
        else setError(reply.message);
      }),
    [onSignedOut],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const active = profiles?.find((profile) => profile.isActive) ?? profiles?.[0];
  if (active) {
    return (
      <JobsScreen
        key={active.id}
        profile={active}
        account={<AccountRow email={email} onSignOut={onSignOut} />}
        onSignedOut={onSignedOut}
      />
    );
  }
  return (
    <div className="screen">
      <AppHeader />
      <main className="content">
        {error ? (
          <Notice action={{ label: 'Try again', run: () => void load() }}>{error}</Notice>
        ) : profiles ? (
          <Notice title="No profile yet">
            Jobs are ranked against your profile, so they’ll show here once you have one.
          </Notice>
        ) : (
          <Notice>Loading…</Notice>
        )}
      </main>
      <AccountRow email={email} onSignOut={onSignOut} />
    </div>
  );
}
