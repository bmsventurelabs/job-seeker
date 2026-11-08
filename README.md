# Job Seeker

A Chrome extension for South African job seekers, backed by one server on xneelo Cloud. The design is in
`docs/Job Seeker — Architecture Plan.md`, next to this repo's folder, and the screens in
`docs/Job Seeker Extension UI.html`. Built so far: the foundations, the backend of Phase 1 (profiles), and Phase 2 (jobs and ranking) with its list and detail screens. The other screens come later.

## Layout

| Path | What |
|---|---|
| `apps/extension` | WXT + React: side panel, service worker (the content script and `adapters/` arrive with autofill) |
| `apps/api` | Express 5 + Mastra: sign-in, routes |
| `apps/worker` | pg-boss jobs running Mastra workflows |
| `apps/site` | Landing page and privacy policy, static behind nginx |
| `packages/db` | Drizzle schema, migrations, job queue |
| `packages/contracts` | Zod schemas shared by extension, api and worker |
| `packages/core` | Pure logic: scoring rules, field matching |
| `packages/llm` | Claude client and prompts |
| `packages/embeddings` | Vectors for profiles and jobs |
| `packages/storage` | S3 client for Garage |
| `packages/observability` | pino + Sentry |
| `packages/config` | tsconfig + ESLint |
| `deploy` | The production server: see `deploy/README.md` |

## Run it locally

Needs Node 24, pnpm and Docker.

```bash
pnpm install
```

```bash
pnpm services:up
```

```bash
cp apps/api/.env.example apps/api/.env && cp apps/worker/.env.example apps/worker/.env
```

For real sign-in, set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `apps/api/.env`: `deploy/README.md`,
"Google sign-in".

```bash
DATABASE_URL=postgres://jobseeker:jobseeker@localhost:54330/jobseeker pnpm --filter @job-seeker/db migrate
```

```bash
pnpm dev
```

Then in Chrome: `chrome://extensions` → Developer mode → **Load unpacked** → `apps/extension/.output/chrome-mv3-dev`.
Click the toolbar icon to open the side panel.

## Check it

```bash
pnpm ci:local
```

The end-to-end test runs the built extension in Chromium against the real api, Postgres and Mastra, with only
Google's page stood in. Once, `pnpm --filter @job-seeker/extension exec playwright install chromium`; then:

```bash
pnpm --filter @job-seeker/extension e2e
```

## Rules worth keeping

- **The user always submits.** The extension fills forms; a person presses Submit.
- **Keys stay on the server.** Everything in `apps/extension` ships to users.
- **Every route checks ownership.** Mastra's built-in routes can't, so `apps/api/src/mastra/routes.ts` lets through
  only what's listed there, and takes the user from the access token, never from the request.
- **The panel holds no tokens.** It asks the service worker, which is the only part that calls the api.

## Trying the CV parser

There are no profile screens yet, so this is how to run the plan's Phase 1 test (5 real CVs, every core field right). It needs `ANTHROPIC_API_KEY` in `apps/worker/.env`, stores nothing, and prints the person's details to the terminal.

```bash
pnpm --filter @job-seeker/worker try-cv /path/to/cv.pdf
```

## Trying the ranking

The jobs screens need a profile and there are no profile screens yet, so this is how to run the plan's Phase 2 test (your own top 10 look right to you). It needs `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY` in `apps/worker/.env`, and Postgres running with the migrations applied. `JSEARCH_API_KEY` and `ADZUNA_APP_ID` + `ADZUNA_APP_KEY` add the South African listings; without them it has only the public company boards, which are mostly remote tech jobs. It fetches jobs into the local database, ranks them for the CV as a throwaway user deleted at the end, and prints the top 10.

```bash
pnpm --filter @job-seeker/worker try-jobs /path/to/cv.pdf
```

Add `--no-fetch` to rank against the jobs already fetched.
