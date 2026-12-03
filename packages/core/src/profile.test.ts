import { CORE_FIELDS, EMPTY_PROFILE_DATA, type ProfileData } from '@job-crawler/contracts';
import { describe, expect, it } from 'vitest';
import { missingFields, profileText } from './profile';

const full: ProfileData = {
  basics: {
    fullName: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '+27 11 555 0100',
    location: 'Johannesburg, ZA',
    linkedinUrl: null,
    websiteUrl: null,
    summary: 'Builds analytical engines.',
  },
  roles: ['Software Engineer'],
  skills: ['TypeScript'],
  experience: [
    {
      title: 'Engineer',
      company: 'Analytical Co',
      location: null,
      startDate: '2020-01',
      endDate: null,
      description: 'Wrote programs.',
    },
  ],
  education: [{ institution: 'Wits', qualification: 'BSc', startDate: null, endDate: '2019' }],
  preferences: { expectedSalary: 'R 65 000', noticePeriod: '1 month', allowedToWorkIn: ['South Africa'] },
};

describe('missingFields', () => {
  it('flags every core field on an empty profile', () => {
    expect(missingFields(EMPTY_PROFILE_DATA)).toEqual([...CORE_FIELDS]);
  });

  it('flags nothing on a full one', () => {
    expect(missingFields(full)).toEqual([]);
  });

  it('treats blank text as missing', () => {
    expect(missingFields({ ...full, basics: { ...full.basics, phone: '   ' } })).toEqual(['basics.phone']);
  });
});

describe('profileText', () => {
  it('holds what the person does', () => {
    const text = profileText(full);
    for (const part of ['Software Engineer', 'TypeScript', 'Builds analytical engines.', 'Engineer at Analytical Co'])
      expect(text).toContain(part);
    expect(text).toContain('BSc, Wits');
  });

  it('leaves out who they are', () => {
    const text = profileText(full);
    for (const part of ['Ada Lovelace', 'ada@example.com', '+27 11 555 0100', 'Johannesburg', 'R 65 000'])
      expect(text).not.toContain(part);
  });

  it('is empty when there is nothing to match on', () => {
    expect(profileText(EMPTY_PROFILE_DATA)).toBe('');
  });
});
