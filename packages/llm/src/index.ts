// The models and the agents' prompts. Claude is reached through OpenRouter; the key lives only on the server.

export * from './cv-parser';
export * from './form-filler';
export * from './page-guide';
export * from './writer';
export * from './job-scorer';
export * from './web-job-reader';

// Haiku for parsing, scoring and form filling; Sonnet for cover letters, tailored CVs and follow-ups.
export const MODELS = {
  haiku: 'anthropic/claude-haiku-5.5',
  sonnet: 'anthropic/claude-sonnet-5.5',
} as const;
export type ModelKey = keyof typeof MODELS;

/** The `provider/model` string for Mastra's model router: OpenRouter, with OpenRouter's name for the model. */
export function mastraModel(key: ModelKey): `openrouter/${string}` {
  return `openrouter/${MODELS[key]}`;
}

/**
 * Goes in every agent call's options: OpenRouter sends the text only to endpoints that keep nothing (zero data
 * retention) and don't train on it, and refuses the call when none is available, as the embeddings do.
 */
export const PRIVATE_ROUTING = {
  providerOptions: { openrouter: { provider: { zdr: true, data_collection: 'deny' } } },
} as const;
