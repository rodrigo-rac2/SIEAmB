# Release and rollback

**Who:** the owner. Nobody else merges into `main`.

## Before

1. Everything for the release is on `develop`, and https://dev.sieamb.org was used by hand after the last merge. Pull requests only run the smoke tests on one browser (#439): start "E2E daily, every browser" by hand in Actions after the last merge and wait for it to pass, or check that last night's run covers it.
2. The pull request `develop → main` is open and its four required checks are green: `quality`, `e2e-smoke`, `e2e-preview`, `branch-policy`.
3. List what the release needs beyond code: migrations, storage buckets, database secrets, variables on Vercel Production. Write the list in the pull request.
4. **Backup of production**, right before, with a label: `gh workflow run db-backup.yml -f label=before-<what>-<date>`. Wait for it to finish and check that the files are there.

## Migrations on production

1. Take the session pooler address of `sieamb-prod` and check that it is `sieamb-prod`.
2. Rehearse: run the migrations inside a transaction and roll it back. A migration that rewrites existing rows is read line by line first, and the rows it will touch are counted.
3. Apply: `DIRECT_URL=<session pooler of sieamb-prod> npm run migrate:deploy -w @sieamb/db`.
4. Write migrations so the code already in production keeps working with them: add, do not rename or drop what the old code reads. That is what lets them run before the merge. One that cannot follow this is said so in the pull request, with its own plan.

## The release

1. Set the new variables on Vercel Production.
2. Merge the pull request. Vercel deploys `main` to https://sieamb.org.
3. Check `/version.json` shows the merged commit.
4. Check by hand, **without writing test data**: the public pages, the forms open, login, the panel. Count registrations and payments before and after: the numbers must only differ by real activity.
5. Check the background job answers (the next run in `cron.job_run_details`, or "Run workflow" on `email-sweep.yml`).
6. Update `.claude/context/STATUS.md` (the "What is where" table and the release section) and add the entry to `HISTORY.md`, through a pull request.

Issues close by themselves when the pull request reaches `main`.

## Going back

- **The code:** in Vercel, Deployments, promote the previous production deployment ("Instant Rollback"). It takes seconds and touches no data. Then revert on `develop` and release the revert, so `main` and production agree again.
- **A new part only:** unset its pair of variables on Vercel Production (for example `VITE_ACCOUNTS_ENABLED` with `ACCOUNTS_ENABLED`) and redeploy. The part disappears; its data stays.
- **The database:** migrations are not undone automatically. When they only add, the previous code runs on the new schema, and leaving them in place is the normal way back. Restoring the backup is the last resort, because it loses every registration and payment made since: see [Database backups and restore](../db-backups.md), and tell the committee first.

## Urgent fix

`hotfix/<issue>-<slug>` from `main`, pull request into `main`, then a pull request into `develop` with the same change.
