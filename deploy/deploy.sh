#!/usr/bin/env bash
# Deploys the newest main to this server. jobcrawler-deploy.timer runs it every minute; it does nothing unless
# origin/main moved. Build, then migrations, then the swap: a failed build or migration leaves the running
# containers alone, and that commit isn't tried again until a newer one lands (or --force).
#
#   sudo /srv/jobcrawler/deploy/deploy.sh             # deploy origin/main if it's new
#   sudo /srv/jobcrawler/deploy/deploy.sh --force     # rebuild and redeploy it anyway
#   sudo /srv/jobcrawler/deploy/deploy.sh --rollback  # back to the previous deployed commit (no build, no migrations)
#
# Runs as root (it reads /etc/jobcrawler); git runs as the repo's owner, whose deploy key reads the repo.
# Everything is inside main(), so bash has read the whole file before git checkout replaces it.
set -euo pipefail

main() {
  local repo=/srv/jobcrawler state=/var/lib/jobcrawler env_file=/etc/jobcrawler/jobcrawler.env
  local owner
  owner=$(stat -c %U "$repo")
  mkdir -p "$state"

  exec 9>/run/jobcrawler-deploy.lock
  flock -n 9 || exit 0

  as_owner() { runuser -u "$owner" -- "$@"; }
  compose() { docker compose --env-file "$env_file" -f "$repo/deploy/compose.yml" "$@"; }
  log() { echo "deploy: $*"; }

  local current previous target
  current=$(cat "$state/deployed" 2>/dev/null || true)

  if [ "${1:-}" = --rollback ]; then
    previous=$(tail -n 2 "$state/history" 2>/dev/null | head -n 1)
    if [ -z "$previous" ] || [ "$previous" = "$current" ]; then
      log "no previous deploy to go back to"
      exit 1
    fi
    log "rolling back ${current:0:7} → ${previous:0:7} (migrations are not undone)"
    as_owner git -C "$repo" checkout --quiet --detach "$previous"
    GIT_COMMIT_SHA=$previous compose up -d --no-build --wait --wait-timeout 180 api worker site
    echo "$previous" >"$state/deployed"
    echo "$previous" >>"$state/history"
    # Otherwise the next timer run would deploy the commit just rolled back from.
    echo "$current" >"$state/failed"
    log "rolled back to ${previous:0:7}; ${current:0:7} won't redeploy until a newer commit lands"
    return
  fi

  as_owner git -C "$repo" fetch --quiet origin main
  target=$(as_owner git -C "$repo" rev-parse origin/main)
  if [ "${1:-}" != --force ]; then
    [ "$target" = "$current" ] && exit 0
    [ "$target" = "$(cat "$state/failed" 2>/dev/null || true)" ] && exit 0
  fi

  log "deploying ${target:0:7} (running: ${current:0:7})"
  as_owner git -C "$repo" checkout --quiet --detach "$target"
  export GIT_COMMIT_SHA=$target

  if ! deploy_commit; then
    echo "$target" >"$state/failed"
    log "FAILED at ${target:0:7}; still running ${current:0:7}"
    exit 1
  fi
  rm -f "$state/failed"
  echo "$target" >"$state/deployed"
  echo "$target" >>"$state/history"
  prune_images
  log "deployed ${target:0:7}"
}

deploy_commit() {
  # One image at a time, at low priority: the server keeps answering while it builds.
  local service
  for service in api worker site caddy; do
    nice -n 10 docker compose --env-file "$env_file" -f "$repo/deploy/compose.yml" build "$service" || return 1
  done
  compose up -d --wait --wait-timeout 120 postgres garage || return 1
  compose run --rm --no-deps api node dist/migrate.mjs || return 1
  compose up -d --remove-orphans --wait --wait-timeout 180 || return 1

  # The api answering through Caddy with the new commit is the real check.
  local api_host version
  api_host=$(sed -n 's/^API_HOST=//p' "$env_file")
  version=$(curl -fsS --max-time 10 --resolve "$api_host:443:127.0.0.1" "https://$api_host/healthz" | jq -r .version) || return 1
  [ "$version" = "${GIT_COMMIT_SHA:0:7}" ] || { log "api reports $version, expected ${GIT_COMMIT_SHA:0:7}"; return 1; }
}

# Keeps the images of the last three deploys (for --rollback), and a week of build cache.
prune_images() {
  local keep image
  keep=$(tail -n 3 "$state/history" | sort -u)
  for image in $(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^jobcrawler-(api|worker|site):'); do
    grep -qx "${image##*:}" <<<"$keep" || docker image rm "$image" >/dev/null || true
  done
  docker image prune -f >/dev/null
  docker builder prune -f --filter until=168h >/dev/null
}

main "$@"
