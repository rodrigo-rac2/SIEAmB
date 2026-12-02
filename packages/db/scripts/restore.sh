#!/usr/bin/env bash
# Loads a backup made by .github/workflows/db-backup.yml into an EMPTY database whose
# schema was already created by the migrations. The backup workflow runs this same file
# against a throwaway database after every backup (#389), so these are tested commands.
# Steps around it (download, decrypt, migrations): docs/db-backups.md.
#
#   restore.sh counts <db-url>                      rows per table, one "schema.table n" per line
#   restore.sh load <public.dump> <auth.dump>       needs TARGET_DB_URL
#   restore.sh compare <before> <after> <restored>  restored counts must sit between the two others
set -euo pipefail

counts() {
  psql "$1" -v ON_ERROR_STOP=1 -AtF ' ' -c "
    select table_schema || '.' || table_name,
           (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint
    from information_schema.tables
    where table_type = 'BASE TABLE'
      and ((table_schema = 'public' and table_name <> '_prisma_migrations')
        or (table_schema = 'auth' and table_name in ('users', 'identities')))
    order by 1"
}

load() {
  local public_dump=$1 auth_dump=$2
  : "${TARGET_DB_URL:?set TARGET_DB_URL to the database to load into}"
  # The plain SQL holds personal data: never leave it behind. Not a local, the trap runs at exit.
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT

  local existing
  existing=$(psql "$TARGET_DB_URL" -v ON_ERROR_STOP=1 -Atc "select (select count(*) from public.users) + (select count(*) from public.pre_registrations) + (select count(*) from auth.users)")
  if [ "$existing" != "0" ]; then
    echo "The target already has data ($existing rows in users, registrations and logins). This loads into an empty database only." >&2
    exit 1
  fi

  # The migrations already filled their own history table, so it is left out.
  pg_restore --list "$public_dump" | grep -v '_prisma_migrations' > "$work/public.list"
  pg_restore --no-owner --no-privileges --data-only -L "$work/public.list" -f "$work/public.sql" "$public_dump"
  pg_restore --no-owner --no-privileges --data-only -f "$work/auth.sql" "$auth_dump"

  # replica: no foreign key checks and no triggers for this session only. The tables come in
  # alphabetical order, so without it payments arrive before the registrations they point at,
  # and the auth.users trigger would write each user a second time. One transaction per file:
  # a failure leaves nothing behind.
  for f in public.sql auth.sql; do
    psql "$TARGET_DB_URL" -v ON_ERROR_STOP=1 --single-transaction -q -o /dev/null \
      -c 'SET session_replication_role = replica' -f "$work/$f"
    echo "loaded $f"
  done

  # The checks were off during the load, so look for what they would have refused.
  local orphans
  orphans=$(psql "$TARGET_DB_URL" -v ON_ERROR_STOP=1 -Atc "
    select coalesce(sum((xpath('/row/c/text()', query_to_xml(format(
      'select count(*) as c from %s x where x.%I is not null and not exists (select 1 from %s y where y.%I = x.%I)',
      c.conrelid::regclass, a.attname, c.confrelid::regclass, fa.attname, a.attname), false, true, '')))[1]::text::bigint), 0)
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_attribute fa on fa.attrelid = c.confrelid and fa.attnum = c.confkey[1]
    where c.contype = 'f' and array_length(c.conkey, 1) = 1
      and c.connamespace in ('public'::regnamespace, 'auth'::regnamespace)")
  if [ "$orphans" != "0" ]; then
    echo "$orphans rows point at a row that is not there. The backup is not consistent." >&2
    exit 1
  fi
  local unmatched
  unmatched=$(psql "$TARGET_DB_URL" -v ON_ERROR_STOP=1 -Atc "
    select (select count(*) from public.users u where not exists (select 1 from auth.users a where a.id = u.id))
         + (select count(*) from auth.users a where not exists (select 1 from public.users u where u.id = a.id))")
  if [ "$unmatched" != "0" ]; then
    echo "$unmatched accounts have a login without a profile, or a profile without a login." >&2
    exit 1
  fi
  echo "restore ok: every link between tables holds, and every login has its profile"
}

compare() {
  local before=$1 after=$2 restored=$3 bad=0 table n lo hi a b
  while read -r table n; do
    a=$(awk -v t="$table" '$1 == t { print $2 }' "$before")
    b=$(awk -v t="$table" '$1 == t { print $2 }' "$after")
    if [ -z "$a" ] || [ -z "$b" ]; then
      echo "DIFF $table: restored $n, missing from the source counts"; bad=1; continue
    fi
    lo=$(( a < b ? a : b )); hi=$(( a > b ? a : b ))
    if [ "$n" -lt "$lo" ] || [ "$n" -gt "$hi" ]; then
      echo "DIFF $table: restored $n, source $a before the dump and $b after"; bad=1
    fi
  done < "$restored"
  # A table of the source that never arrived.
  while read -r table n; do
    grep -q "^$table " "$restored" || { echo "DIFF $table: $n rows in the source, table missing after the restore"; bad=1; }
  done < "$after"
  [ "$bad" = 0 ] || exit 1
  echo "$(wc -l < "$restored" | tr -d ' ') tables, every row count equal to the source"
}

case "${1:-}" in
  counts) counts "${2:?database url}" ;;
  load) load "${2:?public dump}" "${3:?auth dump}" ;;
  compare) compare "${2:?counts before}" "${3:?counts after}" "${4:?restored counts}" ;;
  *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
