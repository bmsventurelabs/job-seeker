import { z } from 'zod';

/** What the ping workflow gives back: the signed-in user as Mastra saw them. */
export const PingResult = z.object({ ok: z.literal(true), userId: z.uuid() });
export type PingResult = z.infer<typeof PingResult>;
