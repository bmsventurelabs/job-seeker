// The Claude client and the agents' prompts. The key lives only on the server.
import Anthropic from '@anthropic-ai/sdk';

export * from './cv-parser';
export * from './form-filler';
export * from './writer';
export * from './job-scorer';
export * from './web-job-reader';

// Haiku for parsing, scoring and form filling; Sonnet for cover letters, tailored CVs and follow-ups.
export const MODELS = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-5',
} as const;
export type ModelKey = keyof typeof MODELS;

/** The `provider/model` string for Mastra's model router. */
export function mastraModel(key: ModelKey): `anthropic/${string}` {
  return `anthropic/${MODELS[key]}`;
}

export function createClaude(apiKey: string): Anthropic {
  return new Anthropic({ apiKey });
}
