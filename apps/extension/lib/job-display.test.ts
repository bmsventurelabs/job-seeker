import { describe, expect, it } from 'vitest';
import { fitLabel, jobPlace, joined, postedAgo, sourceLabel } from './job-display';

describe('job display', () => {
  it('credits Adzuna the way its terms ask', () => {
    expect(sourceLabel('adzuna')).toBe('Jobs by Adzuna');
    expect(sourceLabel('greenhouse')).toBe('Greenhouse');
  });

  it('calls the score a fit, not a chance of an interview', () => {
    expect(fitLabel('High')).toBe('High fit');
  });

  it.each([
    ['Cape Town', false, 'Cape Town'],
    ['Cape Town', true, 'Cape Town · Remote'],
    ['Remote, EMEA', true, 'Remote, EMEA'],
    ['', true, 'Remote'],
    ['', false, ''],
  ])('places a job in %j, remote %j', (location, remote, place) => {
    expect(jobPlace(location, remote)).toBe(place);
  });

  it('says how long ago a job was posted', () => {
    const now = Date.parse('2026-11-07T12:00:00Z');
    expect(postedAgo(null, now)).toBe('');
    expect(postedAgo('2026-11-07T01:00:00.000Z', now)).toBe('Today');
    expect(postedAgo('2026-11-06T01:00:00.000Z', now)).toBe('1 day ago');
    expect(postedAgo('2026-11-01T12:00:00.000Z', now)).toBe('6 days ago');
    expect(postedAgo('2026-07-01T12:00:00.000Z', now)).toBe('4 months ago');
    // A clock a little behind the source's isn't "in the future".
    expect(postedAgo('2026-11-07T13:00:00.000Z', now)).toBe('Today');
  });

  it('leaves out the parts it has nothing for', () => {
    expect(joined('Elastic', '', 'Today')).toBe('Elastic · Today');
  });
});
