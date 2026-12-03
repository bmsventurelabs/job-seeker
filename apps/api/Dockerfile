# Build from the repo root: docker build -f apps/api/Dockerfile .
FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

# Only the packages @job-crawler/api depends on, with their part of the lockfile.
FROM base AS prune
COPY . .
RUN npx -y turbo@2.11.8 prune @job-crawler/api --docker

FROM base AS build
COPY --from=prune /repo/out/json/ .
RUN pnpm install --frozen-lockfile
COPY --from=prune /repo/out/full/ .
RUN pnpm turbo run build --filter=@job-crawler/api
# Production npm dependencies only. Workspace packages are bundled into dist/ (and are devDependencies),
# so the classic deploy is enough; pnpm 10's default needs inject-workspace-packages.
RUN pnpm --filter=@job-crawler/api deploy --prod --legacy /deploy

FROM node:24-slim
# tini as PID 1 forwards signals to node. Node as PID 1 ignores SIGTERM until it has a handler, and its
# imports take seconds, so a redeploy right after a start would hang until SIGKILL.
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /deploy/package.json ./
COPY --from=build /deploy/node_modules ./node_modules
COPY --from=build /repo/apps/api/dist ./dist
# Migrations for the pre-deploy command (node dist/migrate.mjs reads ../drizzle).
COPY --from=build /repo/packages/db/drizzle ./drizzle
USER node
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.mjs"]
