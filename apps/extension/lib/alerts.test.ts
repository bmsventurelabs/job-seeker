import type { Alerts } from '@job-crawler/contracts';
import { describe, expect, it } from 'vitest';
import { checkAlerts } from './alerts';

function fakes(answers: Alerts[], { signedIn = true } = {}) {
  const store: Record<string, unknown> = {};
  const notes: { id: string; title: string; message: string }[] = [];
  const asked: string[] = [];
  let day = '2026-11-09';
  const deps = {
    signedIn: async () => signedIn,
    alerts: async (since: string) => {
      asked.push(since);
      return answers.shift()!;
    },
    storage: {
      get: async (key: string) => ({ [key]: store[key] }),
      set: async (items: Record<string, unknown>) => void Object.assign(store, items),
    },
    notify: async (id: string, title: string, message: string) => notes.push({ id, title, message }),
    today: () => day,
    now: () => new Date('2026-11-09T06:00:00Z'),
  };
  return { deps, notes, asked, nextDay: () => (day = '2026-11-10') };
}

const job = (title: string, score: number) => ({ id: crypto.randomUUID(), title, company: 'Acme', score });

describe('checkAlerts', () => {
  it('starts counting from the first check, then notifies about what is new, and follow-ups once a day', async () => {
    const { deps, notes, asked, nextDay } = fakes([
      { jobs: [job('Bookkeeper', 88)], followUpsDue: 2, checkedAt: '2026-11-09T07:00:00.000Z' },
      { jobs: [], followUpsDue: 2, checkedAt: '2026-11-09T08:00:00.000Z' },
      { jobs: [job('Clerk', 91), job('Payroll', 86)], followUpsDue: 1, checkedAt: '2026-11-10T07:00:00.000Z' },
    ]);
    await checkAlerts(deps);
    expect(asked).toEqual([]);
    expect(notes).toEqual([]);

    await checkAlerts(deps);
    expect(asked).toEqual(['2026-11-09T06:00:00.000Z']);
    expect(notes).toEqual([
      {
        id: 'jobs-2026-11-09T07:00:00.000Z',
        title: 'A new job fits you well',
        message: 'Bookkeeper at Acme · 88',
      },
      {
        id: 'follow-ups-2026-11-09',
        title: '2 follow-ups due',
        message: 'Open the tracker to draft an email or mark it done.',
      },
    ]);

    // Same day: no second reminder.
    await checkAlerts(deps);
    expect(asked.at(-1)).toBe('2026-11-09T07:00:00.000Z');
    expect(notes).toHaveLength(2);

    nextDay();
    await checkAlerts(deps);
    expect(notes.slice(2).map((n) => n.title)).toEqual(['2 new jobs fit you well', '1 follow-up due']);
    expect(notes[2]!.message).toBe('Clerk at Acme · 91\nPayroll at Acme · 86');
  });

  it('does nothing while signed out', async () => {
    const { deps, asked } = fakes([], { signedIn: false });
    await checkAlerts(deps);
    await checkAlerts(deps);
    expect(asked).toEqual([]);
  });
});
