import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import type { ErrorEvent } from '@sentry/node';
import * as Sentry from '@sentry/node';
import { sentryLogHooks, startSentry } from './index';

describe('Sentry from the logs', () => {
  it('reports error lines with their ids only, and nothing below error', async () => {
    const sent: ErrorEvent[] = [];
    startSentry({
      dsn: 'https://key@o0.ingest.sentry.io/1',
      service: 'test',
      release: 'abc',
      inspect: (e) => void sent.push(e),
    });
    const logger = pino({ level: 'info', ...sentryLogHooks() }, { write: () => {} });

    logger.warn({ userId: 'm1' }, 'will retry');
    logger.error(
      { err: new Error('Job failed'), userId: 'm1', attempt: 4, question: 'what they asked' },
      'transcript failed',
    );
    logger.error('queue error');
    await Sentry.flush(100);

    expect(sent).toHaveLength(2);
    const failed = sent.find((e) => e.exception)!;
    expect(failed.exception?.values?.[0]?.value).toBe('Job failed');
    expect(failed.tags).toMatchObject({ userId: 'm1', attempt: '4', service: 'test' });
    expect(failed.release).toBe('abc');
    // Not in the event's data (stack frames show source lines, which here include this test's own text).
    expect(JSON.stringify([failed.tags, failed.extra, failed.contexts])).not.toContain('what they asked');
    expect(sent.find((e) => !e.exception)!.message).toBe('queue error');
  });
});
