# Database backups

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
pg_restore --no-owner --no-privileges --data-only -d "$TARGET_DB_URL" public.dump
pg_restore --no-owner --no-privileges --data-only -d "$TARGET_DB_URL" auth.dump
```

Load `public` before `auth`. The trigger copies each new auth user into `public.users` with `ON CONFLICT DO NOTHING`, so the users restored first are kept as they were.

## Paused projects

The free plan pauses a project after a week without enough activity. `.github/workflows/db-watchdog.yml` checks both projects every 6 hours, restores a paused one and opens an `infra` issue. Supabase only allows unpausing for 90 days after a pause, so act on any watchdog issue that says a restore failed.
