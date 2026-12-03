import { EMPTY_PROFILE_DATA, type NewJob, type ProfileData } from '@job-crawler/contracts';
import { describe, expect, it } from 'vitest';
import {
  adjustScore,
  countriesIn,
  dedupeJobs,
  dedupeKey,
  htmlToText,
  isInSouthAfrica,
  jobFits,
  jobText,
  locationFits,
  MAX_JOB_TEXT_CHARS,
  saysRemote,
  scoringProfile,
  seniorityFits,
  tierFor,
  workCountries,
  yearsOfExperience,
} from './jobs';

const job = (over: Partial<NewJob> = {}): NewJob => ({
  source: 'greenhouse',
  externalId: '1',
  url: 'https://example.com/1',
  applyUrl: 'https://example.com/1/apply',
  title: 'Engineer',
  company: 'Acme',
  location: 'Cape Town',
  remote: false,
  salaryMin: null,
  salaryMax: null,
  description: 'Build things',
  postedAt: null,
  ...over,
});

const NOW = new Date('2026-11-07T00:00:00Z');
const profile = (over: Partial<ProfileData> = {}): ProfileData => ({ ...EMPTY_PROFILE_DATA, ...over });
const role = (startDate: string | null, endDate: string | null) => ({
  title: 'Dev',
  company: 'Acme',
  location: null,
  startDate,
  endDate,
  description: null,
});

describe('htmlToText', () => {
  it('turns escaped and plain HTML into readable text', () => {
    expect(htmlToText('&lt;p&gt;Build &amp;amp; ship&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Node&lt;/li&gt;&lt;/ul&gt;')).toBe(
      'Build & ship\nNode',
    );
    expect(htmlToText('<div>Hi<script>alert(1)</script></div><style>p{}</style><br>R&#8217;s&nbsp;only')).toBe(
      'Hi\nR’s only',
    );
  });
});

describe('jobText', () => {
  it('bounds the ad and says where the job is', () => {
    const text = jobText(job({ remote: true, description: 'x'.repeat(MAX_JOB_TEXT_CHARS + 50) }));
    expect(text.startsWith('Engineer\nAcme\nCape Town · Remote\n')).toBe(true);
    expect(text.match(/x/g)).toHaveLength(MAX_JOB_TEXT_CHARS);
  });
});

describe('de-duplication', () => {
  it('treats case and punctuation as the same job', () => {
    expect(dedupeKey(job({ company: 'ACME, Inc.', title: 'Sr. Engineer' }))).toBe(
      dedupeKey(job({ company: 'acme inc', title: 'SR ENGINEER', location: 'cape town' })),
    );
  });

  it('keeps the better source, whichever came first', () => {
    const adzuna = job({ source: 'adzuna', externalId: 'a' });
    const lever = job({ source: 'lever', externalId: 'l' });
    expect(dedupeJobs([adzuna, lever])).toEqual([lever]);
    expect(dedupeJobs([lever, adzuna])).toEqual([lever]);
    expect(dedupeJobs([adzuna, job({ source: 'lever', title: 'Other' })])).toHaveLength(2);
  });
});

describe('location and work authorisation', () => {
  it('reads countries, towns and capital-letter codes', () => {
    expect(countriesIn('Sandton, Gauteng')).toEqual(['South Africa']);
    expect(countriesIn('Remote - US only')).toEqual(['United States']);
    expect(countriesIn('Remote, US or Canada')).toEqual(['United States', 'Canada']);
    // Words that merely look like codes.
    expect(countriesIn('Join us, in sales')).toEqual([]);
    expect(countriesIn('Lagos, Nigeria')).toEqual(['Nigeria']);
    expect(countriesIn('Niamey, Niger')).toEqual(['Niger']);
  });

  it('tells South African and remote jobs apart', () => {
    expect(isInSouthAfrica('Cape Town, ZA')).toBe(true);
    expect(isInSouthAfrica('Dublin, Ireland')).toBe(false);
    expect(saysRemote('Remote - EMEA')).toBe(true);
    expect(saysRemote('Remotely Ltd office')).toBe(false);
  });

  it('takes a profile with no places as South Africa, and otherwise goes by what it says', () => {
    expect(workCountries(profile())).toEqual(['South Africa']);
    expect(
      workCountries(
        profile({
          basics: { ...EMPTY_PROFILE_DATA.basics, location: 'Cape Town' },
          preferences: { ...EMPTY_PROFILE_DATA.preferences, allowedToWorkIn: ['uk'] },
        }),
      ),
    ).toEqual(['United Kingdom', 'South Africa']);
  });

  const SA = ['South Africa'];
  it.each([
    ['Johannesburg, South Africa', true],
    ['Remote', true],
    ['Polokwane', true],
    ['Remote - EMEA', true],
    ['Remote, Africa', true],
    ['Remote - US only', false],
    ['London, UK', false],
    ['Remote - Europe', false],
    ['Remote, APAC', false],
    ['Cape Town or London', true],
    // As the real boards write them.
    ['Remote, Global', true],
    ['Remote; Remote', true],
    ['Remote/Hybrid', true],
    ['South Africa', true],
    ['NAMER; EMEA', true],
    ['Remote (EMEA)', true],
    ['Remote, EMEA; Europe', true],
    ['Washington, DC', false],
    ['Seattle', false],
    ['Seoul, South Korea', false],
    ['Remote, South Korea', false],
    ['Stockholm, Sweden', false],
    ['Zurich, Switzerland', false],
    ['Ontario - Remote', false],
    ['NAMER', false],
    ['Chile, Remote', false],
    ['SF, NYC, Seattle, Remote', false],
    ['US-Remote', false],
    ['Remote, Canada; Remote, United States', false],
    ['Remote, AMER', false],
    ['Asia; Hong Kong', false],
  ])('for someone in South Africa, %s → %s', (location, fits) => {
    expect(locationFits({ location }, SA)).toBe(fits);
  });

  it('opens up what the person may work in', () => {
    expect(locationFits({ location: 'London, UK' }, ['United Kingdom'])).toBe(true);
    expect(locationFits({ location: 'Remote - Europe' }, ['Germany'])).toBe(true);
  });
});

describe('seniority', () => {
  it('counts overlapping jobs once, a current job up to today, and nothing without dates', () => {
    expect(yearsOfExperience([role('2020-01', '2021-01'), role('2020-07', '2022-01')], NOW)).toBe(2);
    expect(yearsOfExperience([role('2020-01', '2021-01'), role('2022-01', '2023-01')], NOW)).toBe(2);
    expect(yearsOfExperience([role('2020', '2021'), role('2020-06', '2020-08')], NOW)).toBe(1);
    expect(yearsOfExperience([role('2026-05', null)], NOW)).toBe(0.5);
    expect(yearsOfExperience([role(null, null)], NOW)).toBeNull();
    expect(yearsOfExperience([role('2024', '2020')], NOW)).toBeNull();
  });

  it('drops only clear mismatches', () => {
    expect(seniorityFits('Senior Accountant', [], 1)).toBe(false);
    expect(seniorityFits('Senior Accountant', [], 3)).toBe(true);
    expect(seniorityFits('Head of Sales', [], 3)).toBe(false);
    expect(seniorityFits('Graduate Trainee', [], 8)).toBe(false);
    expect(seniorityFits('Accountant', [], 0)).toBe(true);
    expect(seniorityFits('Senior Accountant', [], null)).toBe(true);
  });

  it('lets someone aim at a level by name', () => {
    expect(seniorityFits('Senior Accountant', ['Senior Accountant'], 1)).toBe(true);
    expect(seniorityFits('Junior Developer', ['Junior Developer'], 9)).toBe(true);
  });
});

describe('jobFits', () => {
  it('needs both the place and the level to fit', () => {
    const person = profile({ experience: [role('2025-11', null)] });
    expect(jobFits(job({ title: 'Engineer', location: 'Durban' }), person, NOW)).toBe(true);
    expect(jobFits(job({ title: 'Engineer', location: 'Remote - US' }), person, NOW)).toBe(false);
    expect(jobFits(job({ title: 'Staff Engineer', location: 'Durban' }), person, NOW)).toBe(false);
  });
});

describe('scores', () => {
  it('sets tiers at the floors', () => {
    expect([100, 70, 69, 45, 44, 0].map(tierFor)).toEqual(['High', 'High', 'Medium', 'Medium', 'Low', 'Low']);
  });

  it('leaves a score alone with no feedback, or none like this job', () => {
    expect(adjustScore(60, null, null)).toBe(60);
    expect(adjustScore(60, 0.3, 0.4)).toBe(60);
  });

  it('nudges towards what was saved and away from what was not, by at most 10', () => {
    expect(adjustScore(60, 0.75, null)).toBe(65);
    expect(adjustScore(60, null, 0.75)).toBe(55);
    expect(adjustScore(60, 1, null)).toBe(70);
    expect(adjustScore(60, 0.75, 0.75)).toBe(60);
    expect(adjustScore(98, 1, null)).toBe(100);
    expect(adjustScore(3, null, 1)).toBe(0);
  });
});

describe('scoringProfile', () => {
  it('holds what bears on fit, and no contact details', () => {
    const text = scoringProfile(
      profile({
        basics: {
          ...EMPTY_PROFILE_DATA.basics,
          fullName: 'Ada Lovelace',
          email: 'ada@example.com',
          phone: '+27 82 000 0000',
          location: 'Cape Town',
        },
        roles: ['Engineer'],
        skills: ['TypeScript'],
        experience: [role('2024-11', null)],
        preferences: { ...EMPTY_PROFILE_DATA.preferences, expectedSalary: 'R 60 000' },
      }),
      NOW,
    );
    expect(text).toContain('Lives in: Cape Town');
    expect(text).toContain('May work in: South Africa');
    expect(text).toContain('Years of experience: 2');
    expect(text).toContain('Expected salary: R 60 000');
    expect(text).toContain('TypeScript');
    for (const secret of ['Ada', 'ada@example.com', '+27']) expect(text).not.toContain(secret);
  });
});
