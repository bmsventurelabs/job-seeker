#!/bin/sh
# Prepares an Ubuntu 24.04 server for Job Crawler, and is safe to run again (after a change to this file or the
# systemd units). From the repo checkout on the server:
#
#   sudo /srv/jobcrawler/deploy/setup.sh
#
# Expects the data volume mounted at /mnt/data first (deploy/README.md, "New server").
set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
owner=$(stat -c %U "$repo")

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get -y upgrade
apt-get install -y ca-certificates curl git jq fail2ban unattended-upgrades
timedatectl set-timezone Africa/Johannesburg

# 4 GB swap: builds need room next to the running app.
if [ ! -f /swapfile ]; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

# SSH: keys only, no root login.
cat >/etc/ssh/sshd_config.d/10-jobcrawler.conf <<'EOF'
PasswordAuthentication no
PermitRootLogin no
EOF

# Security updates install themselves; reboot at 03:30 when one needs it.
cat >/etc/apt/apt.conf.d/52-jobcrawler-reboot <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "03:30";
EOF

# Docker from Docker's own apt repository, logs capped.
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" >/etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
mkdir -p /etc/docker
cat >/etc/docker/daemon.json <<'EOF'
{"log-driver": "local", "log-opts": {"max-size": "20m", "max-file": "5"}}
EOF
usermod -aG docker "$owner"
systemctl enable --now docker fail2ban
systemctl restart docker ssh

# Settings: root only. Empty files to fill in from deploy/*.env.example.
install -d -m 700 /etc/jobcrawler
for f in jobcrawler.env app.env; do
  [ -f "/etc/jobcrawler/$f" ] || install -m 600 /dev/null "/etc/jobcrawler/$f"
done

# Data on the volume.
if ! mountpoint -q /mnt/data; then
  echo "warning: /mnt/data isn't a mounted volume; data would land on the boot disk" >&2
fi
mkdir -p /mnt/data/postgres /mnt/data/garage/meta /mnt/data/garage/data /mnt/data/caddy /mnt/data/backups /var/lib/jobcrawler

# Deploys every minute, backups nightly.
install -m 644 "$repo"/deploy/systemd/jobcrawler-*.service "$repo"/deploy/systemd/jobcrawler-*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable jobcrawler-deploy.timer jobcrawler-backup.timer

echo
echo "Setup done. Fill in /etc/jobcrawler/jobcrawler.env and app.env, then deploy/README.md, \"First deploy\"."
