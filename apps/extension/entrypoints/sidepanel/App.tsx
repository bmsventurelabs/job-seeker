// The empty side panel of Phase 0: sign in, and call the authenticated Mastra endpoint. The screens in
// docs/Job Seeker Extension UI.html are built on top of this later.
import type { MeResponse } from '@job-seeker/contracts';
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import type { Reply, Requests, RequestType } from '@/lib/messages';

async function ask<T extends RequestType>(type: T): Promise<Reply<Requests[T]>> {
  try {
    return (await browser.runtime.sendMessage({ type })) as Reply<Requests[T]>;
  } catch {
    return { ok: false, code: 'failed', message: 'Something went wrong. Try again.' };
  }
}

export function App() {
  const [user, setUser] = useState<MeResponse | null | undefined>(undefined);
  const [note, setNote] = useState('');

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

  async function ping() {
    const reply = await ask('mastra.ping');
    setNote(reply.ok ? `Mastra answered for ${reply.data.userId}` : reply.message);
    if (!reply.ok && reply.code === 'signed_out') setUser(null);
  }

  if (user === undefined) return null;
  return (
    <main>
      {user ? (
        <>
          <p>{user.email}</p>
          <button onClick={() => void ping()}>Call Mastra</button>{' '}
          <button onClick={() => void signOut()}>Sign out</button>
        </>
      ) : (
        <button onClick={() => void signIn()}>Sign in with Google</button>
      )}
      {note && <p role="status">{note}</p>}
    </main>
  );
}
