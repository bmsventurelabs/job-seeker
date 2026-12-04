import type { PageOutline } from '@job-crawler/contracts';
import { describe, expect, it } from 'vitest';
import { localGuide, scrubOutline } from './page-guide';

const page = (over: Partial<PageOutline> = {}): PageOutline => ({
  url: 'https://www.example.com/jobs/1',
  title: 'Job',
  headings: [],
  dialogs: [],
  hasPassword: false,
  hasCaptcha: false,
  hasMedia: false,
  fields: [],
  actions: [],
  ...over,
});

describe('scrubOutline', () => {
  it('takes the person, and any email address or phone number, out of what is sent', () => {
    const out = scrubOutline(
      page({
        headings: ['Hi Thandi', 'Thandi Nkosi’s profile'],
        dialogs: ['We sent a code to thandi@example.com and +27 82 555 1234'],
        actions: [{ ref: 'a1', label: 'Nkosi, Thandi', opensHost: null, inDialog: false }],
      }),
      ['Thandi Nkosi', 'thandi@example.com', null],
    );
    expect(out.headings).toEqual(['Hi [you]', '[you]’s profile']);
    expect(out.dialogs).toEqual(['We sent a code to [email] and [phone]']);
    expect(out.actions[0]!.label).toBe('[you], [you]');
  });
});

describe('localGuide', () => {
  it('tells a sign-in from a sign-up, and offers no way past them', () => {
    expect(localGuide(page({ hasPassword: true })).kind).toBe('sign_in');
    expect(localGuide(page({ hasPassword: true, headings: ['Create your account'] })).kind).toBe('create_account');
    expect(localGuide(page({ hasCaptcha: true })).kind).toBe('gate');
    expect(localGuide(page({ hasMedia: true })).kind).toBe('assessment');
  });

  it('offers a pop-up’s way on to the job, never one that signs up', () => {
    const guide = localGuide(
      page({
        actions: [
          { ref: 'a1', label: 'Apply now', opensHost: null, inDialog: false },
          { ref: 'a2', label: 'Sign up for alerts', opensHost: null, inDialog: true },
          { ref: 'a3', label: 'No thanks, take me to the job', opensHost: null, inDialog: true },
        ],
      }),
    );
    expect(guide.kind).toBe('job_ad');
    expect(guide.next).toEqual({ ref: 'a3', label: 'No thanks, take me to the job', opensHost: null });
  });
});
