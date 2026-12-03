# Deploying Ink on one small Linux VM

One VM runs three containers from `compose.yaml`: `prod`, `staging` (same image build, separate env files and data folders) and `caddy`, which gets HTTPS certificates for both hostnames by itself. Only Caddy opens ports (80 and 443). Each app keeps its SQLite file in its own folder: `data/prod/ink.db` and `data/staging/ink.db`.

A VM with 1 vCPU and 2 GB of memory is enough for the app. The AI runs elsewhere (`INK_PROVIDER` = a hosted provider; Ollama on the VM is not sized here).

## 1. One-time setup

1. Create an Ubuntu 24.04 (or similar) VM and two DNS `A` records pointing at its IP, for example `ink.example.edu` (prod) and `ink-staging.example.edu` (staging). Open ports 80 and 443 in the VM's firewall.
2. Install Docker Engine with the Compose plugin ([docs.docker.com/engine/install](https://docs.docker.com/engine/install/)) and the backup tools: `sudo apt-get install -y git sqlite3 age`.
3. Get the code: `git clone https://github.com/AyaCherkaoui/GAIT.git /srv/ink && cd /srv/ink`.
4. Make the data folders. The containers run as the `node` user (uid 1000), so that user must own them:
   ```
   mkdir -p data/prod data/staging
   sudo chown 1000:1000 data/prod data/staging
   ```
5. Hostnames for Caddy, in `/srv/ink/.env` (git ignores it):
   ```
   PROD_HOST=ink.example.edu
   STAGING_HOST=ink-staging.example.edu
   ```
6. One env file per app, `.env.prod` and `.env.staging` (git ignores both; `chmod 600` them). Start from `.env.example`, and set at least these. Use a different `AUTH_SECRET` in each (`openssl rand -base64 32`):
   ```
   INK_PROVIDER=anthropic
   ANTHROPIC_API_KEY=...
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   AUTH_SECRET=...
   APP_URL=https://ink.example.edu            # staging: https://ink-staging.example.edu
   DIRECTOR_EMAIL=director@example.edu
   ALLOWED_EMAIL_DOMAIN=example.edu
   INK_RETENTION_DAYS=365
   ```
   Do not set `INK_DB` (the image sets it to `/data/ink.db`) and never set `INK_TEST_TOOLS` on either.
   `ARIA_FOLDER_ID` is only used by `npm run sync-aria`; see "ARIA index" below.

## 2. Google sign-in: redirect URIs for both hosts

1. Open [Google Cloud Console, Credentials](https://console.cloud.google.com/apis/credentials) and the OAuth client Ink uses.
2. A hosted site needs the client type **Web application** (a Desktop client may refuse a non-localhost redirect). Create one if needed and put its id and secret in both env files.
3. Under "Authorized redirect URIs" add both:
   ```
   https://ink.example.edu/api/auth/callback
   https://ink-staging.example.edu/api/auth/callback
   ```
4. Save. It can take a few minutes to apply. If the sign-in page then says `redirect_uri_mismatch`, the host or `APP_URL` in the env file does not match exactly (no trailing slash).

## 3. Deploy staging from a branch, then prod from main

Staging first, from the branch you want to try:
```
cd /srv/ink
git fetch origin
git checkout <branch> && git pull origin <branch>
docker compose build staging
docker compose up -d staging caddy
curl -fsS https://ink-staging.example.edu/api/health      # {"ok":true}
```
Open the staging host, sign in, and try the change. When it is right and merged to `main`:
```
git checkout main && git pull origin main
docker compose build prod
docker compose up -d prod
curl -fsS https://ink.example.edu/api/health
docker compose ps        # prod, staging and caddy should say "healthy" / "running"
```
Name the services in `up -d` (do not run it bare after checking out a branch). Roll back by checking out the previous commit and running the same `build prod` and `up -d prod`; the data folder is not touched by a deploy.

`docker compose logs -f prod` shows the app log (route, error name and status only; never prompts or student text).

## 4. Backups

`scripts/backup.sh` takes a consistent copy of the live database (`VACUUM INTO`, safe while the app runs), encrypts it with [age](https://github.com/FiloSottile/age) to a public key, and deletes backups older than `INK_RETENTION_DAYS` (same number as the purge rule; empty or 0 keeps all). The private key is never needed on the VM except to test a restore.

1. On your own computer: `age-keygen -o ink-backup.key`. It prints the public key (`age1...`). Keep `ink-backup.key` in a password manager, **not** on the VM: without it the backups cannot be read.
2. Try it once by hand (as root, so SQLite can open the files owned by uid 1000):
   ```
   sudo INK_DB=/srv/ink/data/prod/ink.db INK_BACKUP_DIR=/srv/ink/backups INK_BACKUP_RECIPIENT=age1... INK_RETENTION_DAYS=365 bash /srv/ink/scripts/backup.sh
   ```
3. Cron line (`sudo crontab -e`, root), nightly at 03:17:
   ```
   17 3 * * * INK_DB=/srv/ink/data/prod/ink.db INK_BACKUP_DIR=/srv/ink/backups INK_BACKUP_RECIPIENT=age1... INK_RETENTION_DAYS=365 bash /srv/ink/scripts/backup.sh >> /var/log/ink-backup.log 2>&1
   ```
4. Copy `/srv/ink/backups` off the VM too (a VM disk loss takes the backups with it); `rclone` or `rsync` to storage you already have works. The files are encrypted, so any storage is fine.
5. Test a restore (monthly, and after any change): copy the key to the VM for a moment, run, then delete it.
   ```
   sudo INK_DB=/srv/ink/data/prod/ink.db INK_BACKUP_DIR=/srv/ink/backups INK_BACKUP_IDENTITY=/root/ink-backup.key bash /srv/ink/scripts/restore-test.sh
   ```
   It decrypts the newest backup to a temp file, checks the file opens and passes SQLite's integrity check, and compares the row count of every table with the live database. It prints `Restore test passed` or exits 1 with the tables that differ. Run it right after a backup: people using the app in between make small differences that are not a failure of the backup.
6. To restore for real: stop the app (`docker compose stop prod`), decrypt with `age -d -i ink-backup.key -o ink.db <file>.age`, replace `data/prod/ink.db` (remove `ink.db-wal` and `ink.db-shm` next to it), `sudo chown 1000:1000` it, then `docker compose start prod`.

Backups follow the data retention rule: a backup is kept at most `INK_RETENTION_DAYS` days, so rows purged from the database disappear from every backup within that time.

## ARIA index and purge

`npm run sync-aria` and `npm run purge` need Node and `npm ci` (they are not in the slim image). From a checkout on the VM, with the app stopped for `purge`: `INK_DB=/srv/ink/data/prod/ink.db npm run purge`. This is not scripted or tested here; the ARIA sync also needs a one-time Google sign-in that saves `.google-token.json`.

## Checks that run in CI

- `npm run eval-check`: the eval scorer on fixed good and bad outputs, no key.
- `npm run backup-check`: backup, retention, restore test (and that it fails on a mismatch) on a throwaway database and key.
- `npm run eval`: the 80 AI cases against the real provider; only in the `Evals` workflow, and only when the `INK_EVAL_KEY` secret is set (see AGENTS.md).
