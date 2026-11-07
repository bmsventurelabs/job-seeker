#!/usr/bin/env bash
# The CI checks from .github/workflows/ci.yml, run on this machine. Run it before merging to main: the server
# deploys every push to main without waiting for checks (deploy/). Keep the steps in step with ci.yml.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain)" ]; then
  echo "warning: uncommitted changes, so this checks the working tree, not the commit" >&2
fi

step() { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }

step pnpm install --frozen-lockfile
pnpm install --frozen-lockfile
step format:check
pnpm format:check
step lint
pnpm lint
step typecheck
pnpm typecheck
step docker compose up
docker compose up -d --wait
step test
REQUIRE_SERVICES=1 pnpm test
step docker build api
docker build -f apps/api/Dockerfile .
step docker build worker
docker build -f apps/worker/Dockerfile .
step build
pnpm build

printf '\n\033[1;32m✓ all CI checks passed\033[0m\n'
