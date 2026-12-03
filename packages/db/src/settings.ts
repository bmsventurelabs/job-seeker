import { DEFAULT_SETTINGS, Settings } from '@job-crawler/contracts';
import { eq } from 'drizzle-orm';
import type { Db } from './client';
import { userSettings } from './schema';

/** A user's settings: their row, or the defaults until they change one. A stored value that no longer fits is reset. */
export async function loadSettings(db: Db, userId: string): Promise<Settings> {
  const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
  if (!row) return DEFAULT_SETTINGS;
  const parsed = Settings.safeParse({
    sources: { ...DEFAULT_SETTINGS.sources, ...row.sources },
    search: row.search,
    alertScore: row.alertScore,
    maxJobAgeDays: row.maxJobAgeDays,
  });
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

/** Saves a user's whole settings. */
export async function saveSettings(db: Db, userId: string, settings: Settings): Promise<void> {
  await db
    .insert(userSettings)
    .values({ userId, ...settings })
    .onConflictDoUpdate({ target: userSettings.userId, set: settings });
}
