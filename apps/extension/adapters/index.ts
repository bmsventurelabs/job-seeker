// The adapters, one per form builder, and the AI fallback for any other form.
import { ashby } from './ashby';
import { careers24 } from './careers24';
import { generic } from './generic';
import { greenhouse } from './greenhouse';
import { lever } from './lever';
import { pnet } from './pnet';
import { successfactors } from './successfactors';
import type { Adapter } from './types';
import { onWorkday, workday } from './workday';

/**
 * In the order they are tried. Lever comes before Greenhouse: its form shares Greenhouse's id. The fallback comes last:
 * it takes any form that looks like an application.
 */
export const ADAPTERS: Adapter[] = [workday, lever, greenhouse, ashby, successfactors, pnet, careers24, generic];

/** The adapter for the form on this page, or null. */
export function findAdapter(): Adapter | null {
  return ADAPTERS.find((adapter) => adapter.detect()) ?? null;
}

/**
 * The adapter of a form shown one page at a time, when this is its site or its form is open: the page is watched for
 * the next one.
 */
export const pagedAdapter = (): Adapter | null =>
  onWorkday() ? workday : (ADAPTERS.find((adapter) => adapter.step && adapter.detect()) ?? null);

/** Frames of known form builders, which an employer's own careers page often embeds. */
const BUILDER_FRAMES =
  /^https:\/\/([\w-]+\.)*(greenhouse\.io|lever\.co|ashbyhq\.com|successfactors\.(com|eu)|sapsf\.(com|eu))$/;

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
