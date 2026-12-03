# Production: one server on xneelo Cloud

Job Crawler runs on one Ubuntu 24.04 server in xneelo's Johannesburg data centre. Everything is Docker Compose,
built on the server from this repo. A push to `main` deploys within a few minutes, with no CI gate: run
`pnpm ci:local` before merging.

| | |
|---|---|
| Server | `jobcrawler-prod`, flavor `s-g-2cpu-4gb` (2 vCPU, 4 GB, 4 GB swap), 20 GB premium boot volume, Public network |
| Data | volume `jobcrawler-data`, 20 GB Standard, mounted at `/mnt/data` (Postgres, Garage, certificates, backups) |
| Firewall | security groups `jobcrawler-web` (80, 443 from anywhere, IPv4 and IPv6) and `jobcrawler-ssh` (22 from your IP) |
| Code | `/srv/jobcrawler`, a clone of this repo with a read-only deploy key, checked out at the deployed commit |
| Settings | `/etc/jobcrawler/jobcrawler.env` and `/etc/jobcrawler/app.env`, root only; templates `*.env.example` here |

| File | What |
|---|---|
| `compose.yml` | caddy, api, worker, site, postgres (pgvector), garage (the S3 bucket) |
| `Caddyfile`, `caddy/Dockerfile` | TLS for every host (Let's Encrypt over Cloudflare DNS), reverse proxy |
| `garage.toml`, `garage-init.sh` | the bucket: one Garage node; one-time bucket and key setup |
| `deploy.sh` + `systemd/jobcrawler-deploy.*` | deploys `origin/main` when it moves, checked every minute |
| `backup.sh` + `systemd/jobcrawler-backup.*` | nightly `pg_dump` (7 days on the server, 30 off-site) and an off-site copy of the bucket |
| `setup.sh` | prepares the server: updates, swap, SSH, Docker, folders, timers |

xneelo has no API, no managed database, no object storage and **makes no backups**; the server's operating
system, patching and backups are ours (security updates install themselves, with a reboot at 03:30 if needed).

## Everyday

```bash
ssh ubuntu@<server-ip>
sudo journalctl -u jobcrawler-deploy -n 50        # recent deploys
cd /srv/jobcrawler/deploy
alias dc='sudo docker compose --env-file /etc/jobcrawler/jobcrawler.env -f compose.yml'
dc ps                                            # what's running and healthy
dc logs -f --tail 100 api                        # api logs (worker, caddy, postgres, garage, site)
dc restart api
sudo ./deploy.sh --force                         # redeploy the current main now
sudo ./deploy.sh --rollback                      # back to the previous deploy (migrations stay applied)
```

`curl https://api.jobcrawler.online/healthz` shows the deployed commit (`version`). A deploy that fails (build, migration,
health check) leaves the old containers running and isn't retried until a newer commit lands; the reason is in
`journalctl -u jobcrawler-deploy`.

## New server

Repeat to replace or rebuild it: xneelo can't rebuild an instance, so a new server is a new instance, and the data
volume moves to it.

1. xneelo dashboard:
   - **Compute → Key Pairs → Import Public Key**: your `~/.ssh/id_ed25519.pub`, whole line.
   - **Network → Security Groups**: `jobcrawler-web` with ingress HTTP (80) and HTTPS (443) from `0.0.0.0/0`
     and from `::/0`; `jobcrawler-ssh` with ingress SSH (22) from `<your-ip>/32`.
   - **Storage → Volumes → Create Volume**: `jobcrawler-data`, Standard, 20 GB, empty (skip when moving it).
   - **Compute → Instances → Launch Instance**: Ubuntu 24.04, `s-g-2cpu-4gb`, 20 GB premium boot, network Public,
     key pair, groups `jobcrawler-web` + `jobcrawler-ssh` (not `default`), nothing under Config & Password.
   - The instance's **Actions → Attach Volume** → `jobcrawler-data`.
2. On the server (`ssh ubuntu@<ip>`), mount the volume. Format it **only when `blkid` prints nothing**:
   ```bash
   sudo blkid /dev/vdb || sudo mkfs.ext4 -L jobcrawler-data /dev/vdb
   echo "UUID=$(sudo blkid -s UUID -o value /dev/vdb) /mnt/data ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab
   sudo mkdir -p /mnt/data && sudo systemctl daemon-reload && sudo mount -a && df -h /mnt/data
   ```
3. A read-only deploy key for the repo:
   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/github_deploy -N "" -C "jobcrawler-prod deploy"
   printf 'Host github.com\n  IdentityFile ~/.ssh/github_deploy\n  IdentitiesOnly yes\n' >> ~/.ssh/config
   cat ~/.ssh/github_deploy.pub
   ```
   Add it at GitHub → repo → Settings → Deploy keys, **without** write access. Then:
   ```bash
   sudo mkdir -p /srv/jobcrawler && sudo chown ubuntu:ubuntu /srv/jobcrawler
   git clone git@github.com:<owner>/<repo>.git /srv/jobcrawler
   sudo /srv/jobcrawler/deploy/setup.sh
   ```
4. Settings: `sudo nano /etc/jobcrawler/jobcrawler.env` from `jobcrawler.env.example`, then the bucket:
   ```bash
   sudo /srv/jobcrawler/deploy/garage-init.sh
   ```
   and `sudo nano /etc/jobcrawler/app.env` from `app.env.example`, with the S3 key it printed.
5. First deploy, then the timers take over:
   ```bash
   sudo /srv/jobcrawler/deploy/deploy.sh --force
   sudo systemctl start jobcrawler-deploy.timer jobcrawler-backup.timer
   ```
6. Check it before DNS points here: `curl --resolve api.jobcrawler.online:443:<ip> https://api.jobcrawler.online/healthz`.

## DNS (Cloudflare)

| Name | Type | Value | Proxy |
|---|---|---|---|
| `api` | A | server IPv4 | Proxied |
| `@`, `www` | A | server IPv4 | Proxied |
| `files` | A (+ AAAA) | server IPv4 (IPv6) | **DNS only**, TTL 1 min |

SSL/TLS mode **Full (strict)**. `files` stays DNS only: presigned URLs are signed for that host. A new server means
new A records; the proxied ones take effect at once.

## Google sign-in

1. Google Cloud console → Credentials → Create OAuth client → **Web application**.
2. Authorized redirect URI: `https://api.jobcrawler.online/auth/google/callback` (locally,
   `http://localhost:3000/auth/google/callback`).
3. `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `/etc/jobcrawler/app.env`, and the extension's id in
   `EXTENSION_IDS`.

## Backups

- Nightly at 02:15: `pg_dump -Fc` to `/mnt/data/backups` (7 days) and, when `OFFSITE_*` is set, to
  `<OFFSITE_BUCKET>/jobcrawler/db/` (30 days). The bucket is mirrored to `<OFFSITE_BUCKET>/jobcrawler/files/`, because
  CVs can't be rebuilt. `sudo journalctl -u jobcrawler-backup` shows the last runs.
- Volume snapshots (dashboard) aren't consistent while Postgres writes; for one, `dc stop postgres garage`
  first and `dc start postgres garage` after. They're no substitute for the dumps.

### Restore

```bash
sudo systemctl stop jobcrawler-deploy.timer        # no deploy starts the api halfway through
dc stop api worker
dc exec -T postgres pg_restore -U jobcrawler -d jobcrawler --clean --if-exists --no-owner --no-acl < /mnt/data/backups/<file>.dump
dc start api worker
sudo systemctl start jobcrawler-deploy.timer
```

From the off-site copy: download it with the same rclone settings as `backup.sh`, then restore as above. Files go
back into the bucket with `rclone sync`, the other way round.

## Changing a key

Edit `/etc/jobcrawler/app.env` (or `jobcrawler.env`), then `dc up -d` to recreate what uses it. Where each one is
made:

| Key | Where |
|---|---|
| `OPENROUTER_API_KEY` | openrouter.ai → Keys (Claude and the vectors) |
| `JSEARCH_API_KEY` | rapidapi.com → JSearch → subscribe, then your app's key |
| `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | developer.adzuna.com → your application |
| `TAVILY_API_KEY` | app.tavily.com → API keys |
| `GOOGLE_CLIENT_ID` / `_SECRET` | Google Cloud Console → Credentials → the Web client; add a secret, then disable the old one |
| `AUTH_JWT_SECRET` | `openssl rand -base64 48`; signs everyone out |
| `S3_*` | `garage key create`, `garage bucket allow`, then `garage key delete` the old one |
| `POSTGRES_PASSWORD` | `dc exec postgres psql -U jobcrawler -c "alter user jobcrawler password '…'"`, then both env files |
| `CLOUDFLARE_API_TOKEN` | Cloudflare → API Tokens, Edit zone DNS for this zone |

Revoke the old key where it was made once the new one works.

## Growing

- More CPU or memory: dashboard → the instance → **Resize Instance** (about a minute down; confirm it after).
- More disk: **Storage → Volumes → Extend Volume**, then on the server `sudo resize2fs /dev/vdb`. Volumes grow but
  never shrink.
