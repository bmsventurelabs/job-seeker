#!/usr/bin/env bash
# One-time bucket setup (safe to run again): gives the Garage node its storage, makes the bucket and a key for the
# api and worker, and prints what goes in /etc/jobcrawler/app.env.
#
#   sudo /srv/jobcrawler/deploy/garage-init.sh [bucket] [capacity]    # defaults: jobcrawler-files 15G
set -euo pipefail

bucket=${1:-jobcrawler-files}
capacity=${2:-15G}
compose() { docker compose --env-file /etc/jobcrawler/jobcrawler.env -f /srv/jobcrawler/deploy/compose.yml "$@"; }
garage() { compose exec -T garage /garage "$@"; }

compose up -d --wait garage

# The node's id (64 hex characters); the layout lists the first 16 once it has a role.
node=$(garage node id -q | cut -d@ -f1)
if ! garage layout show | grep -q "${node:0:16}"; then
  garage layout assign -z jnb -c "$capacity" "$node"
  garage layout apply --version 1
fi

garage bucket info "$bucket" >/dev/null 2>&1 || garage bucket create "$bucket"
garage key info jobcrawler-app >/dev/null 2>&1 || garage key create jobcrawler-app
garage bucket allow --read --write --owner "$bucket" --key jobcrawler-app

echo
echo "In /etc/jobcrawler/app.env (the api and worker): S3_BUCKET=$bucket, and from this key"
echo "Key ID → S3_ACCESS_KEY_ID, Secret key → S3_SECRET_ACCESS_KEY:"
garage key info jobcrawler-app --show-secret
