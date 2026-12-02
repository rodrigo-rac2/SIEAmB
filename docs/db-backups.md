# Database backups

> One of the [runbooks](runbooks/README.md).

`.github/workflows/db-backup.yml` dumps the production database (`sieamb-prod`) every Sunday at 06:00 UTC: the `public` schema with its data, plus the `auth.users` and `auth.identities` rows. Each dump is encrypted with the `BACKUP_PASSPHRASE` repository secret (gpg, AES256) and uploaded to a private Cloudflare R2 bucket (#379). The bucket cannot be listed or read without its access key, so the files are protected twice: by the bucket and by the passphrase. Keep a copy of the passphrase outside GitHub, because a secret can't be read back once it's saved.

The workflow needs four repository secrets: `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (an R2 API token with "Object Read & Write" on that bucket only). Rodrigo keeps the same four in `.env.local`. A run fails, loudly, if one is missing or if a file is not in the bucket afterwards.

Until 2026-12 the files were assets of the `db-backups` release of this repository, which is public. They were copied to the bucket and removed from the release.

## Archive dump

For a dump that should be easy to find later, for example the final one after registrations close, run the workflow by hand with a label:

```bash
gh workflow run db-backup.yml -f label=final-2027
```

The files are named `sieamb-prod-{public,auth}-<UTC timestamp>-<label>.dump.gpg`.

## Restore

```bash
export AWS_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID> AWS_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY> AWS_DEFAULT_REGION=auto
R2="--endpoint-url https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com"
aws s3 ls s3://<R2_BUCKET>/ $R2                       # pick the stamp
aws s3 cp s3://<R2_BUCKET>/sieamb-prod-public-<stamp>.dump.gpg . $R2
aws s3 cp s3://<R2_BUCKET>/sieamb-prod-auth-<stamp>.dump.gpg . $R2
gpg --decrypt sieamb-prod-public-<stamp>.dump.gpg > public.dump
gpg --decrypt sieamb-prod-auth-<stamp>.dump.gpg > auth.dump
```

On a new or empty project, create the schema with the migrations first. They also create what the dumps leave out: the grants, the RLS policies and the `auth.users` trigger. Don't run the seed. Then load the data, using the target's session pooler URL, because the direct host is IPv6-only:

```bash
DIRECT_URL="$TARGET_DB_URL" npm run -w packages/db migrate:deploy
TARGET_DB_URL="$TARGET_DB_URL" packages/db/scripts/restore.sh load public.dump auth.dump
DIRECT_URL="$TARGET_DB_URL" npm run -w packages/db migrate:status   # "Database schema is up to date!"
```

`restore.sh` refuses a target that already has users or registrations. It leaves the migrations' own history table out, loads each dump in one transaction with the foreign key checks and the triggers off for that session (`session_replication_role = replica`), and then checks what the load skipped: no row pointing at a missing one, and every login with its profile. The reasons are written in the script. It needs `psql` and `pg_restore` 17 or newer.

Delete `public.dump` and `auth.dump` when done. They hold personal data in plain form.

### Tested on every backup

After uploading, the workflow restores the files it has just made into an empty Supabase database on the runner, with these same commands, and compares the row count of every table with production. A backup that does not restore fails the run (#389). The files are already in the bucket by then, so a failed test never costs a backup.

### First test, by hand

2026-12-01: the backup of that day was downloaded from the bucket, decrypted and loaded into an empty local Supabase database (Postgres 17, `supabase start`) with the steps above. The row count of every table matched production, no foreign key was left pointing at a missing row, and `migrate:status` reported the schema up to date.

## Paused projects

The free plan pauses a project after a week without enough activity. `.github/workflows/db-watchdog.yml` checks both projects every 6 hours, restores a paused one and opens an `infra` issue. Supabase only allows unpausing for 90 days after a pause, so act on any watchdog issue that says a restore failed.
