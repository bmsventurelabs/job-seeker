#!/usr/bin/env bash
# One-time bucket setup (safe to run again): gives the Garage node its storage, makes the bucket and a key for the
# api and worker, and prints what goes in /etc/jobseeker/app.env.
#
#   sudo /srv/jobseeker/deploy/garage-init.sh [bucket] [capacity]    # defaults: jobseeker-files 15G
set -euo pipefail

bucket=${1:-jobseeker-files}
capacity=${2:-15G}
compose() { docker compose --env-file /etc/jobseeker/jobseeker.env -f /srv/jobseeker/deploy/compose.yml "$@"; }
garage() { compose exec -T garage /garage "$@"; }

compose up -d --wait garage

# The node's id (64 hex characters); the layout lists the first 16 once it has a role.
node=$(garage node id -q | cut -d@ -f1)
if ! garage layout show | grep -q "${node:0:16}"; then
  garage layout assign -z jnb -c "$capacity" "$node"
  garage layout apply --version 1
fi

garage bucket info "$bucket" >/dev/null 2>&1 || garage bucket create "$bucket"
garage key info jobseeker-app >/dev/null 2>&1 || garage key create jobseeker-app
garage bucket allow --read --write --owner "$bucket" --key jobseeker-app

echo
echo "In /etc/jobseeker/app.env (the api and worker): S3_BUCKET=$bucket, and from this key"
echo "Key ID → S3_ACCESS_KEY_ID, Secret key → S3_SECRET_ACCESS_KEY:"
garage key info jobseeker-app --show-secret
