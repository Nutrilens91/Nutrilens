#!/usr/bin/env bash
# Restore a pg_dump archive into a SCRATCH database for the restore drill
# (docs/runbooks/restore-drill.md). Never use this on production.
#   PRODUCTION_DATABASE_HOST=<prod host> scripts/ops/restore-scratch.sh <dump file> <scratch url>
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <dump file> <scratch database url>" >&2
  exit 2
fi
dump="$1"
target="$2"

if [ -z "${PRODUCTION_DATABASE_HOST:-}" ]; then
  echo "Set PRODUCTION_DATABASE_HOST so this script can refuse to restore over production." >&2
  exit 2
fi
case "$target" in
  *"$PRODUCTION_DATABASE_HOST"*)
    echo "Refusing: the target looks like the production database." >&2
    exit 2
    ;;
esac

if [ -f "$dump.sha256" ]; then
  ( cd "$(dirname "$dump")" && sha256sum --check --quiet "$(basename "$dump").sha256" )
  echo "checksum ok"
else
  echo "warning: no checksum file next to the dump" >&2
fi

start="$(date -u +%s)"
pg_restore --no-owner --no-privileges --clean --if-exists --exit-on-error --dbname="$target" "$dump"
end="$(date -u +%s)"
echo "restore finished in $((end - start)) s. Now run the verifier (restore-drill.md step 4)."
