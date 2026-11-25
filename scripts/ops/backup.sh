#!/usr/bin/env bash
# Nightly logical backup of the NutriLens database (scripts/ops/README.md).
#   scripts/ops/backup.sh <database url> <output dir>
# Writes nutrilens-<UTC timestamp>.dump (pg_dump custom format) and a .sha256 checksum.
# Never prints the database URL (it can contain a password).
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <database url> <output dir>" >&2
  exit 2
fi
url="$1"
out="$2"
mkdir -p "$out"
umask 077

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$out/nutrilens-$stamp.dump"

pg_dump --format=custom --compress=9 --no-owner --no-privileges --file="$file" "$url"
( cd "$out" && sha256sum "$(basename "$file")" > "$(basename "$file").sha256" )

# Quick sanity check: the archive's table of contents is readable.
pg_restore --list "$file" > /dev/null
echo "backup written: $file ($(wc -c < "$file") bytes)"
