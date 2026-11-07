import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/d',
  AUTH_JWT_SECRET: 'x'.repeat(32),
  EXTENSION_IDS: 'a'.repeat(32),
};

describe('loadEnv', () => {
  it('fills in defaults', () => {
    const env = loadEnv(base);
    expect(env.PORT).toBe(3000);
    expect(env.PUBLIC_URL).toBe('http://localhost:3000');
    expect(env.EXTENSION_IDS).toEqual(['a'.repeat(32)]);
  });

  it('refuses a short JWT secret', () => {
    expect(() => loadEnv({ ...base, AUTH_JWT_SECRET: 'short' })).toThrow(/AUTH_JWT_SECRET/);
  });

  it('refuses half a Google client', () => {
    expect(() => loadEnv({ ...base, GOOGLE_CLIENT_ID: 'id' })).toThrow(/GOOGLE_CLIENT_ID/);
  });

  it('refuses something that is not an extension id', () => {
    expect(() => loadEnv({ ...base, EXTENSION_IDS: 'not-an-id' })).toThrow(/EXTENSION_IDS/);
  });
});
