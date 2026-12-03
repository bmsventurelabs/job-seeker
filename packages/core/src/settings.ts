import type { JobSource, SettingsSources } from '@job-crawler/contracts';

/** The job sources a person's switches leave on. */
export function sourcesFor(sources: SettingsSources): JobSource[] {
  return [
    ...(sources.boards ? (['greenhouse', 'lever', 'ashby'] as const) : []),
    ...(sources.jsearch ? (['jsearch'] as const) : []),
    ...(sources.adzuna ? (['adzuna'] as const) : []),
    ...(sources.web ? (['tavily'] as const) : []),
    ...(sources.pages ? (['page'] as const) : []),
  ];
}
