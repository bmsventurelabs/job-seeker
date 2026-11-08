// The adapters, one per form builder. Workday, SAP SuccessFactors, PNet/Careers24, Ashby and the AI fallback for
// everything else arrive later in Phase 3.
import { greenhouse } from './greenhouse';
import { lever } from './lever';
import type { Adapter } from './types';

export const ADAPTERS: Adapter[] = [greenhouse, lever];

/** The adapter for the form on this page, or null. Lever is checked first: its form shares Greenhouse's id. */
export function findAdapter(): Adapter | null {
  return [lever, greenhouse].find((adapter) => adapter.detect()) ?? null;
}

/** Frames of known form builders, which an employer's own careers page often embeds. */
const BUILDER_FRAMES = /^https:\/\/([\w-]+\.)*(greenhouse\.io|lever\.co)$/;

/** The origin of an embedded form builder's frame on this page, or null. */
export function embeddedBuilder(): string | null {
  for (const frame of document.querySelectorAll('iframe[src]')) {
    try {
      const { origin } = new URL((frame as HTMLIFrameElement).src, location.href);
      if (BUILDER_FRAMES.test(origin)) return origin;
    } catch {
      // Not a URL.
    }
  }
  return null;
}
