import { z } from 'zod';

// The settings screen from docs/Job Crawler Extension UI.html: which sources fill the jobs list, when jobs are searched
// and ranked, when to send a notification, and how old a job may be.

/** The mockup's four switches, and web search. Company career boards are Greenhouse, Lever and Ashby. */
export const SettingsSources = z.object({
  jsearch: z.boolean(),
  adzuna: z.boolean(),
  boards: z.boolean(),
  /** Job adverts found by searching the web with Tavily. */
  web: z.boolean(),
  /** Jobs saved from pages the person visits. */
  pages: z.boolean(),
});
export type SettingsSources = z.infer<typeof SettingsSources>;

export const SEARCH_SCHEDULES = ['morning', 'twice', 'manual'] as const;
export const SearchSchedule = z.enum(SEARCH_SCHEDULES);
export type SearchSchedule = z.infer<typeof SearchSchedule>;

export const ALERT_SCORES = [60, 75, 85] as const;
export const JOB_AGE_DAYS = [7, 14, 30] as const;

export const Settings = z.object({
  sources: SettingsSources,
  search: SearchSchedule,
  /** A notification for a new job scoring over this; null for none. */
  alertScore: z.union([z.literal(60), z.literal(75), z.literal(85)]).nullable(),
  maxJobAgeDays: z.union([z.literal(7), z.literal(14), z.literal(30)]),
});
export type Settings = z.infer<typeof Settings>;

/** The mockup's choices, until the person changes them. */
export const DEFAULT_SETTINGS: Settings = {
  sources: { jsearch: true, adzuna: true, boards: true, web: true, pages: false },
  search: 'morning',
  alertScore: 75,
  maxJobAgeDays: 14,
};

/** PUT /settings: any of them. */
export const SettingsUpdate = Settings.extend({ sources: SettingsSources.partial() }).partial();
export type SettingsUpdate = z.infer<typeof SettingsUpdate>;

/** GET /alerts?since=: what the extension may notify about. */
export const AlertsQuery = z.object({ since: z.iso.datetime({ offset: true }) });
export const Alerts = z.object({
  /** New since then, scoring over the person's alert score, best first. */
  jobs: z.array(z.object({ id: z.uuid(), title: z.string(), company: z.string(), score: z.number().int() })),
  /** Follow-ups whose day has come. */
  followUpsDue: z.number().int(),
  /** When this was worked out: the next `since`. */
  checkedAt: z.iso.datetime(),
});
export type Alerts = z.infer<typeof Alerts>;
