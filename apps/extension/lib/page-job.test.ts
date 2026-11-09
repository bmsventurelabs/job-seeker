import { describe, expect, it } from 'vitest';
import { htmlToText, pageJob, type RawPage } from './page-job';

const raw = (over: Partial<RawPage>): RawPage => ({
  url: 'https://careers.example.co.za/jobs/42',
  title: 'Creditors Clerk | Example Careers',
  heading: 'Creditors Clerk',
  siteName: 'Example Careers',
  ldJson: [],
  text: 'Reconcile supplier statements.',
  ...over,
});

describe('pageJob', () => {
  it('reads a schema.org JobPosting, however the page nests it', () => {
    const posting = {
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebPage', name: 'Jobs' },
        {
          '@type': ['JobPosting'],
          title: 'Creditors Clerk',
          hiringOrganization: { '@type': 'Organization', name: 'Protea Foods' },
          jobLocation: [{ '@type': 'Place', address: { addressLocality: 'Durban', addressCountry: { name: 'ZA' } } }],
          description: '<p>Reconcile supplier statements &amp; pay on time.</p><ul><li>Pastel</li><li>Excel</li></ul>',
        },
      ],
    };
    expect(pageJob(raw({ ldJson: ['{ broken', JSON.stringify(posting)] }))).toEqual({
      url: 'https://careers.example.co.za/jobs/42',
      title: 'Creditors Clerk',
      company: 'Protea Foods',
      location: 'Durban, ZA',
      description: 'Reconcile supplier statements & pay on time.\n• Pastel\n• Excel',
    });
  });

  it('marks a remote posting', () => {
    const posting = {
      '@type': 'JobPosting',
      title: 'Bookkeeper',
      description: 'Books.',
      jobLocationType: 'TELECOMMUTE',
    };
    expect(pageJob(raw({ ldJson: [JSON.stringify(posting)] }))?.location).toBe('Remote');
  });

  it('falls back to the heading and the main text, and gives up on an empty page', () => {
    expect(pageJob(raw({}))).toEqual({
      url: 'https://careers.example.co.za/jobs/42',
      title: 'Creditors Clerk',
      company: 'Example Careers',
      location: '',
      description: 'Reconcile supplier statements.',
    });
    expect(pageJob(raw({ heading: '', title: '', text: 'x' }))).toBeNull();
    expect(pageJob(raw({ text: '  ' }))).toBeNull();
  });

  it('turns HTML into text', () => {
    expect(htmlToText('A<br>B<script>alert(1)</script>&#39;C&#x27;&nbsp;D&bogus;')).toBe("A\nB'C' D&bogus;");
  });
});
