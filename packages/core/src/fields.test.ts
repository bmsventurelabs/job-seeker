import { EMPTY_PROFILE_DATA, type ProfileData } from '@job-crawler/contracts';
import { describe, expect, it } from 'vitest';
import {
  cleanLabel,
  formProfileText,
  isDemographic,
  keyFromLabel,
  matchOption,
  profileValue,
  questionKey,
} from './fields';

const data: ProfileData = {
  ...EMPTY_PROFILE_DATA,
  basics: {
    ...EMPTY_PROFILE_DATA.basics,
    fullName: 'Thandi Mary Nkosi',
    email: 'thandi@example.com',
    phone: '+27 82 555 0101',
    location: 'Cape Town',
    linkedinUrl: 'https://linkedin.com/in/thandi',
  },
  skills: ['IFRS', 'Xero'],
  experience: [
    {
      title: 'Financial Accountant',
      company: 'Acme',
      location: 'Cape Town',
      startDate: '2021-03',
      endDate: null,
      description: null,
    },
    { title: 'Bookkeeper', company: 'Old Co', location: null, startDate: '2018', endDate: '2021', description: null },
  ],
  preferences: { expectedSalary: 'R 65 000', noticePeriod: '1 month', allowedToWorkIn: ['South Africa'] },
};

describe('profileValue', () => {
  it('splits the name into first and the rest', () => {
    expect(profileValue('firstName', data)).toBe('Thandi');
    expect(profileValue('lastName', data)).toBe('Mary Nkosi');
    expect(profileValue('fullName', data)).toBe('Thandi Mary Nkosi');
  });

  it('takes the current job from the experience with no end date', () => {
    expect(profileValue('currentCompany', data)).toBe('Acme');
    expect(profileValue('currentTitle', data)).toBe('Financial Accountant');
    const left = { ...data, experience: data.experience.slice(1) };
    expect(profileValue('currentCompany', left)).toBeNull();
  });

  it('is null for what the profile lacks', () => {
    expect(profileValue('website', data)).toBeNull();
    expect(profileValue('firstName', { ...data, basics: { ...data.basics, fullName: 'Thandi' } })).toBeNull();
  });
});

describe('labels', () => {
  it('drops required marks', () => {
    expect(cleanLabel('Email *')).toBe('Email');
    expect(cleanLabel('Phone ✱')).toBe('Phone');
    expect(questionKey('Will you require visa sponsorship?*')).toBe('will you require visa sponsorship');
  });

  it('knows the profile fields by their whole label', () => {
    expect(keyFromLabel('First Name*')).toBe('firstName');
    expect(keyFromLabel('Last Name')).toBe('lastName');
    expect(keyFromLabel('Full name ✱')).toBe('fullName');
    expect(keyFromLabel('E-mail address')).toBe('email');
    expect(keyFromLabel('LinkedIn Profile')).toBe('linkedin');
    expect(keyFromLabel('LinkedIn URL')).toBe('linkedin');
    expect(keyFromLabel('Current company')).toBe('currentCompany');
    expect(keyFromLabel('Current location')).toBe('location');
  });

  it('leaves questions as questions', () => {
    expect(keyFromLabel("What's the name you'd prefer us to use throughout the interview process?")).toBeNull();
    expect(keyFromLabel('Have you previously worked at or consulted for GitLab?')).toBeNull();
  });

  it('spots demographic questions', () => {
    expect(isDemographic('Gender')).toBe(true);
    expect(isDemographic('Veteran Status')).toBe(true);
    expect(isDemographic('Are you Hispanic/Latino?')).toBe(true);
    expect(isDemographic('Will you require sponsorship?')).toBe(false);
  });
});

describe('matchOption', () => {
  const options = ['Yes', 'No, I do not', 'Prefer not to say'];

  it('finds the option an answer means', () => {
    expect(matchOption(options, 'yes')).toBe('Yes');
    expect(matchOption(options, 'No')).toBe('No, I do not');
    expect(matchOption(options, 'no.')).toBe('No, I do not');
    expect(matchOption(['South Africa', 'South Sudan'], 'south africa')).toBe('South Africa');
  });

  it('refuses an answer that means none, or more than one', () => {
    expect(matchOption(options, 'Maybe')).toBeNull();
    expect(matchOption(['Yes - Intern', 'Yes - Full Time'], 'Yes')).toBeNull();
    expect(matchOption(options, '')).toBeNull();
  });
});

describe('formProfileText', () => {
  it('says what the person has done, without their name or contact details', () => {
    const text = formProfileText(data);
    expect(text).toContain('Financial Accountant at Acme. Cape Town, 2021-03 to now');
    expect(text).toContain('Notice period: 1 month');
    expect(text).toContain('Allowed to work in: South Africa');
    expect(text).not.toContain('Thandi');
    expect(text).not.toContain('example.com');
    expect(text).not.toContain('+27');
    expect(text).not.toContain('linkedin');
  });
});
