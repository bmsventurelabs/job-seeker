import type { Application } from '@job-crawler/contracts';
import { describe, expect, it } from 'vitest';
import { counts, due, dueLine, shortDay, toCsv } from './tracker';

const app = (over: Partial<Application>): Application => ({
  id: crypto.randomUUID(),
  jobId: null,
  profileId: null,
  title: 'Bookkeeper',
  company: 'Protea Foods',
  url: null,
  status: 'applied',
  appliedAt: '2026-11-01',
  followUpOn: '2026-11-08',
  notes: '',
  hasCoverLetter: false,
  ...over,
});

const TODAY = '2026-11-09';

describe('tracker', () => {
  it('counts by status', () => {
    const list = [app({}), app({}), app({ status: 'interview' }), app({ status: 'closed' })];
    expect(counts(list)).toEqual({ applied: 2, follow_up: 0, interview: 1, offer: 0, closed: 1 });
  });

  it('lists the follow-ups whose day has come, longest waiting first, never for offers or closed ones', () => {
    const late = app({ title: 'Late', followUpOn: '2026-11-02' });
    const today = app({ title: 'Today', followUpOn: TODAY, status: 'interview' });
    const list = [
      today,
      late,
      app({ title: 'Later', followUpOn: '2026-11-10' }),
      app({ title: 'None', followUpOn: null }),
      app({ title: 'Closed', status: 'closed' }),
      app({ title: 'Offer', status: 'offer' }),
    ];
    expect(due(list, TODAY).map((a) => a.title)).toEqual(['Late', 'Today']);
    expect(dueLine(late, TODAY)).toBe('Applied 8 days ago · no reply');
    expect(dueLine(today, TODAY)).toBe('Interview · follow-up due today');
    expect(dueLine(app({ appliedAt: '2026-11-08' }), TODAY)).toBe('Applied yesterday · no reply');
  });

  it('shows a day as the mockup does', () => {
    expect(shortDay('2026-11-04')).toBe('Nov 4');
  });

  it('exports a CSV a spreadsheet reads safely', () => {
    const csv = toCsv([
      app({ title: 'Clerk, payroll', notes: 'Said "soon"\nCall back', url: 'https://example.com/1' }),
      app({ company: '=HYPERLINK("http://evil")', followUpOn: null }),
    ]);
    expect(csv.split('\r\n')).toEqual([
      'Role,Company,Status,Applied on,Follow up on,Link,Notes',
      '"Clerk, payroll",Protea Foods,Applied,2026-11-01,2026-11-08,https://example.com/1,"Said ""soon""\nCall back"',
      `Bookkeeper,"'=HYPERLINK(""http://evil"")",Applied,2026-11-01,,,`,
      '',
    ]);
  });
});
