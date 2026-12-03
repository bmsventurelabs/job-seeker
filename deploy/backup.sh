#!/usr/bin/env bash
# Nightly backup (jobcrawler-backup.timer): a pg_dump kept 7 days on the data volume and, when OFFSITE_* is set in
# /etc/jobcrawler/jobcrawler.env, 30 days in the off-site bucket. The CV bucket is copied off-site too, because CVs
# can't be rebuilt. xneelo makes no backups.
#
#   sudo /srv/jobcrawler/deploy/backup.sh
#
# Restore: deploy/README.md, "Restore".
set -euo pipefail

env_file=/etc/jobcrawler/jobcrawler.env
app_env=/etc/jobcrawler/app.env
compose() { docker compose --env-file "$env_file" -f /srv/jobcrawler/deploy/compose.yml "$@"; }
setting() { sed -n "s/^$1=//p" "$env_file"; }
app_setting() { sed -n "s/^$1=//p" "$app_env"; }

dir="$(setting DATA_DIR)"
dir="${dir:-/mnt/data}/backups"
mkdir -p "$dir"
name="jobcrawler-$(date +%Y-%m-%d-%H%M).dump"

compose exec -T postgres pg_dump -U jobcrawler -d jobcrawler -Fc >"$dir/$name.part"
mv "$dir/$name.part" "$dir/$name"
find "$dir" -name 'jobcrawler-*.dump' -mtime +7 -delete
echo "backup: $dir/$name ($(du -h "$dir/$name" | cut -f1))"

if [ -n "$(setting OFFSITE_BUCKET)" ]; then
  # rclone in a container on the compose network, configured from the environment: the remotes are called
  # "offsite" and "garage".
  offsite() {
    docker run --rm --network jobcrawler_default -v "$dir:/backups:ro" \
      -e RCLONE_CONFIG_OFFSITE_TYPE=s3 \
      -e RCLONE_CONFIG_OFFSITE_PROVIDER=Other \
      -e RCLONE_CONFIG_OFFSITE_ENDPOINT="$(setting OFFSITE_ENDPOINT)" \
      -e RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID="$(setting OFFSITE_ACCESS_KEY_ID)" \
      -e RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY="$(setting OFFSITE_SECRET_ACCESS_KEY)" \
      -e RCLONE_CONFIG_OFFSITE_REGION=auto \
      -e RCLONE_CONFIG_OFFSITE_NO_CHECK_BUCKET=true \
      -e RCLONE_CONFIG_GARAGE_TYPE=s3 \
      -e RCLONE_CONFIG_GARAGE_PROVIDER=Other \
      -e RCLONE_CONFIG_GARAGE_ENDPOINT=http://garage:3900 \
      -e RCLONE_CONFIG_GARAGE_REGION=garage \
      -e RCLONE_CONFIG_GARAGE_FORCE_PATH_STYLE=true \
      -e RCLONE_CONFIG_GARAGE_ACCESS_KEY_ID="$(app_setting S3_ACCESS_KEY_ID)" \
      -e RCLONE_CONFIG_GARAGE_SECRET_ACCESS_KEY="$(app_setting S3_SECRET_ACCESS_KEY)" \
      rclone/rclone:1.75.2 "$@"
  }
  target="$(setting OFFSITE_BUCKET)/$(setting OFFSITE_FOLDER)"
  offsite copyto "/backups/$name" "offsite:$target/db/$name"
  offsite delete --min-age 30d "offsite:$target/db"
  echo "backup: copied to $target/db/$name"

  # A mirror, not an archive: a file removed by "delete my data" leaves the off-site copy on the next run.
  offsite sync "garage:$(app_setting S3_BUCKET)" "offsite:$target/files"
  echo "backup: bucket copied to $target/files"
fi

# A heartbeat (e.g. Better Stack, UptimeRobot): it alerts when a night goes by without one.
heartbeat="$(setting BACKUP_HEARTBEAT_URL)"
[ -z "$heartbeat" ] || curl -fsS --max-time 10 -o /dev/null "$heartbeat"
