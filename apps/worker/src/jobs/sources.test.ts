import { describe, expect, it } from 'vitest';
import {
  type Board,
  eachLimited,
  fetchAdzuna,
  fetchBoards,
  fetchJSearch,
  normaliseAdzuna,
  normaliseAshby,
  normaliseGreenhouse,
  normaliseJSearch,
  normaliseLever,
} from './sources';

const board = (platform: Board['platform'], slug = 'acme'): Board => ({ platform, slug, company: 'Acme' });

/** Shapes as these APIs sent them on 2026-11-07 (boards), or as documented (JSearch, Adzuna). */
const greenhouse = {
  id: 4622190,
  title: 'Support Engineer ',
  absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/4622190',
  company_name: 'Acme Remote Jobs ',
  location: { name: 'Remote - EMEA' },
  content: '&lt;p&gt;Help &amp;amp; fix&lt;/p&gt;',
  first_published: '2026-10-10T16:55:19-04:00',
  updated_at: '2026-10-24T16:08:01-04:00',
  departments: [],
};
const lever = {
  id: '7c5d03b5',
  text: 'Compliance Manager',
  hostedUrl: 'https://jobs.lever.co/acme/7c5d03b5',
  applyUrl: 'https://jobs.lever.co/acme/7c5d03b5/apply',
  createdAt: 1785824225174,
  workplaceType: 'remote',
  country: 'SG',
  descriptionPlain: 'About the role',
  additionalPlain: 'Benefits',
  lists: [{ text: 'You will', content: '<li>Review</li><li>Report</li>' }],
  categories: { location: 'Asia', allLocations: ['Asia', 'Cape Town'] },
};
const ashby = {
  id: 'db808740',
  title: ' Technical Support Engineer',
  location: 'Remote',
  secondaryLocations: [],
  address: { postalAddress: { addressCountry: 'US | EU' } },
  isRemote: true,
  workplaceType: 'Remote',
  isListed: true,
  jobUrl: 'https://jobs.ashbyhq.com/acme/db808740',
  applyUrl: 'https://jobs.ashbyhq.com/acme/db808740/application',
  descriptionPlain: 'Support our users',
  publishedAt: '2026-11-06T15:25:28.875+00:00',
};
const jsearch = {
  job_id: 'abc==',
  job_title: 'Accountant',
  employer_name: 'Acme',
  job_description: 'Keep the books',
  job_apply_link: 'https://acme.example/apply',
  job_google_link: 'https://www.google.com/search?q=acme',
  job_city: 'Sandton',
  job_state: 'Gauteng',
  job_country: 'ZA',
  job_is_remote: false,
  job_min_salary: 30000,
  job_max_salary: 40000,
  job_salary_period: 'MONTH',
  job_posted_at_datetime_utc: '2026-11-05T08:00:00.000Z',
};
const adzuna = {
  id: 5150,
  title: '<strong>Nurse</strong>',
  description: 'Care for patients…',
  redirect_url: 'https://www.adzuna.co.za/land/ad/5150',
  created: '2026-11-04T10:00:00Z',
  company: { display_name: 'Acme Clinic' },
  location: { display_name: 'Durban, KwaZulu-Natal' },
  salary_min: 300000.5,
  salary_max: 400000,
  salary_is_predicted: '0',
};

describe('normalising', () => {
  it('greenhouse: unescapes the ad, sees "remote" in the place, keys by board', () => {
    expect(normaliseGreenhouse(greenhouse, board('greenhouse'))).toEqual({
      source: 'greenhouse',
      externalId: 'acme:4622190',
      url: greenhouse.absolute_url,
      applyUrl: greenhouse.absolute_url,
      title: 'Support Engineer',
      company: 'Acme',
      location: 'Remote - EMEA',
      remote: true,
      salaryMin: null,
      salaryMax: null,
      description: 'Help & fix',
      postedAt: greenhouse.first_published,
    });
  });

  it('lever: takes every location, the lists, and the time in milliseconds', () => {
    expect(normaliseLever(lever, board('lever'))).toMatchObject({
      externalId: 'acme:7c5d03b5',
      applyUrl: lever.applyUrl,
      location: 'Asia; Cape Town',
      remote: true,
      description: 'About the role\nYou will\nReview\nReport\nBenefits',
      postedAt: new Date(1785824225174).toISOString(),
    });
  });

  it('ashby: says which countries "Remote" means, when the posting does', () => {
    expect(normaliseAshby(ashby, board('ashby'))).toMatchObject({
      externalId: 'acme:db808740',
      title: 'Technical Support Engineer',
      location: 'Remote, US | EU',
      remote: true,
      postedAt: ashby.publishedAt,
    });
    expect(normaliseAshby({ ...ashby, location: 'Remote - EMEA' }, board('ashby'))).toMatchObject({
      location: 'Remote - EMEA',
    });
    expect(normaliseAshby({ ...ashby, workplaceType: 'Hybrid' }, board('ashby'))).toMatchObject({ remote: false });
  });

  it('jsearch: gives salaries in rand a year, and only those', () => {
    expect(normaliseJSearch(jsearch)).toMatchObject({
      externalId: 'abc==',
      url: jsearch.job_google_link,
      applyUrl: jsearch.job_apply_link,
      location: 'Sandton, Gauteng, ZA',
      salaryMin: 360000,
      salaryMax: 480000,
    });
    expect(normaliseJSearch({ ...jsearch, job_salary_period: 'YEAR' })).toMatchObject({ salaryMin: 30000 });
    expect(normaliseJSearch({ ...jsearch, job_salary_period: 'HOUR' })).toMatchObject({ salaryMin: null });
    expect(normaliseJSearch({ ...jsearch, job_salary_currency: 'USD' })).toMatchObject({ salaryMin: null });
  });

  it('adzuna: leaves out its own salary estimates', () => {
    expect(normaliseAdzuna(adzuna)).toMatchObject({
      externalId: '5150',
      title: 'Nurse',
      company: 'Acme Clinic',
      location: 'Durban, KwaZulu-Natal',
      remote: false,
      salaryMin: 300001,
      salaryMax: 400000,
    });
    expect(normaliseAdzuna({ ...adzuna, salary_is_predicted: '1' })).toMatchObject({ salaryMin: null });
  });
});

/** Answers each URL by the first matching rule; everything it was asked is kept. */
function fakeFetch(rules: [RegExp, unknown | number][]) {
  const requests: { url: string; headers: Headers }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    requests.push({ url, headers: new Headers(init?.headers) });
    const rule = rules.find(([pattern]) => pattern.test(url));
    if (!rule) throw new Error(`connection refused ${url}`);
    const [, answer] = rule;
    return typeof answer === 'number'
      ? new Response('nope', { status: answer })
      : new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

describe('fetching', () => {
  it('jsearch asks for South Africa with the key in a header', async () => {
    const { fetchImpl, requests } = fakeFetch([[/jsearch/, { status: 'OK', data: { jobs: [jsearch] } }]]);
    const { jobs, failures } = await fetchJSearch('secret', ['nurse'], fetchImpl);
    expect(jobs).toHaveLength(1);
    expect(failures).toEqual([]);
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe('/search-v2');
    expect(url.searchParams.get('query')).toBe('nurse in South Africa');
    expect(url.searchParams.get('country')).toBe('za');
    expect(url.search).not.toContain('secret');
    expect(requests[0]!.headers.get('x-rapidapi-key')).toBe('secret');
  });

  it('adzuna asks the South African site, and a failure never shows the key in its URL', async () => {
    const { fetchImpl, requests } = fakeFetch([
      [/what=nurse/, { results: [adzuna] }],
      [/what=chef/, 429],
    ]);
    const { jobs, failures } = await fetchAdzuna(
      { appId: 'id', appKey: 'secret' },
      ['nurse', 'chef', 'cook'],
      fetchImpl,
    );
    expect(jobs.map((job) => job.externalId)).toEqual(['5150']);
    expect(requests[0]!.url).toContain('/jobs/za/search/1');
    expect(failures.sort()).toEqual(['adzuna: HTTP 429', 'adzuna: unreachable']);
    expect(failures.join()).not.toContain('secret');
  });

  it('boards keep remote and South African jobs, and what is listed', async () => {
    const { fetchImpl } = fakeFetch([
      [
        /greenhouse/,
        {
          jobs: [
            greenhouse,
            { ...greenhouse, id: 2, location: { name: 'New York, NY' } },
            { ...greenhouse, id: 3, location: { name: 'Johannesburg, South Africa' } },
          ],
        },
      ],
      [/lever/, [lever]],
      [/ashby/, { jobs: [ashby, { ...ashby, id: 'hidden', isListed: false }] }],
    ]);
    const { jobs, failures } = await fetchBoards([board('greenhouse'), board('lever'), board('ashby')], fetchImpl);
    expect(failures).toEqual([]);
    expect(jobs.map((job) => job.externalId).sort()).toEqual([
      'acme:3',
      'acme:4622190',
      'acme:7c5d03b5',
      'acme:db808740',
    ]);
  });

  it('a board that is down or changed shape costs only itself, and quotes nothing', async () => {
    const { fetchImpl } = fakeFetch([
      [/greenhouse.*down/, 500],
      [/greenhouse.*odd/, { jobs: 'Zzyzx' }],
      [/greenhouse.*fine/, { jobs: [greenhouse] }],
    ]);
    const { jobs, failures } = await fetchBoards(
      [board('greenhouse', 'down'), board('greenhouse', 'odd'), board('greenhouse', 'fine')],
      fetchImpl,
    );
    expect(jobs).toHaveLength(1);
    expect(failures.sort()).toEqual(['greenhouse/down: HTTP 500', 'greenhouse/odd: unexpected shape']);
  });

  it('leaves out listings that are incomplete or link anywhere but the web', async () => {
    const { fetchImpl } = fakeFetch([
      [
        /jsearch/,
        {
          data: {
            jobs: [
              { ...jsearch, job_id: 'script', job_apply_link: 'javascript:alert(1)' },
              { ...jsearch, job_id: 'untitled', job_title: '' },
              { ...jsearch, job_id: 'anon', employer_name: null },
              { ...jsearch, job_id: 'good' },
            ],
          },
        },
      ],
    ]);
    const { jobs } = await fetchJSearch('k', ['x'], fetchImpl);
    expect(jobs.map((job) => job.externalId)).toEqual(['good']);
  });
});

describe('eachLimited', () => {
  it('does every item, never more than the limit at once', async () => {
    let running = 0;
    let most = 0;
    const done: number[] = [];
    await eachLimited([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      done.push(item);
    });
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(most).toBe(3);
  });
});

// The real boards, when asked for: they need no key, but their contents change.
describe.skipIf(!process.env['LIVE_BOARDS'])('boards, live', () => {
  it('answer in the shapes these parsers expect', async () => {
    const { BOARDS } = await import('./catalogue');
    const { jobs, failures } = await fetchBoards(BOARDS);
    console.log(`${jobs.length} jobs; failures: ${failures.join(', ') || 'none'}`);
    expect(failures).toEqual([]);
    expect(jobs.length).toBeGreaterThan(50);
    for (const source of ['greenhouse', 'lever', 'ashby']) {
      expect(jobs.filter((job) => job.source === source).length).toBeGreaterThan(0);
    }
    expect(jobs.every((job) => job.title && job.company)).toBe(true);
    expect(jobs.filter((job) => job.description.length > 200).length).toBeGreaterThan(jobs.length * 0.9);
  }, 120_000);
});
