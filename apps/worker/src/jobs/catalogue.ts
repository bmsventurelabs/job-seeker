// What ingest-jobs asks for. The plan's order: remote tech companies first, South African employers next (their list is
// still to be drawn up). Each of these boards answered on 2026-11-07.
import type { Board } from './sources';

export const BOARDS: Board[] = [
  { platform: 'greenhouse', slug: 'gitlab', company: 'GitLab' },
  { platform: 'greenhouse', slug: 'elastic', company: 'Elastic' },
  { platform: 'greenhouse', slug: 'cloudflare', company: 'Cloudflare' },
  { platform: 'greenhouse', slug: 'datadog', company: 'Datadog' },
  { platform: 'greenhouse', slug: 'vercel', company: 'Vercel' },
  { platform: 'greenhouse', slug: 'figma', company: 'Figma' },
  { platform: 'greenhouse', slug: 'stripe', company: 'Stripe' },
  { platform: 'lever', slug: 'binance', company: 'Binance' },
  { platform: 'lever', slug: 'spotify', company: 'Spotify' },
  { platform: 'ashby', slug: 'zapier', company: 'Zapier' },
  { platform: 'ashby', slug: 'deel', company: 'Deel' },
  { platform: 'ashby', slug: 'linear', company: 'Linear' },
  { platform: 'ashby', slug: 'supabase', company: 'Supabase' },
  { platform: 'ashby', slug: 'posthog', company: 'PostHog' },
  { platform: 'ashby', slug: 'ramp', company: 'Ramp' },
  { platform: 'ashby', slug: 'notion', company: 'Notion' },
  { platform: 'ashby', slug: 'openai', company: 'OpenAI' },
];

/**
 * A fixed list across the launch audience's industries, not the users' target roles: the overview promises that the only
 * data leaving the country is the text sent for AI tasks, and these searches go to JSearch and Adzuna.
 */
export const SEARCH_TERMS = [
  'software developer',
  'data analyst',
  'IT support',
  'accountant',
  'bookkeeper',
  'financial manager',
  'sales representative',
  'marketing',
  'human resources',
  'administrator',
  'customer service',
  'call centre agent',
  'teacher',
  'nurse',
  'pharmacist',
  'mechanical engineer',
  'electrical engineer',
  'civil engineer',
  'project manager',
  'logistics',
  'driver',
  'retail manager',
  'legal',
  'chef',
];
