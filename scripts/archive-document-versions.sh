#!/usr/bin/env bash
# Run after capture or from cron against a trusted, atomically published report.
set -euo pipefail
umask 077

if ! { [[ $# == 5 ]] || [[ $# == 7 && $6 == --local-backup ]]; }; then
  echo 'usage: archive-document-versions.sh ORG_ID CAPTURE_JSON ARCHIVE_DIR KEY_FILE AUDIT_DIR [--local-backup ROOT]' >&2
  exit 2
fi
org="$1"
report="$2"
root="$(realpath -e -- "$3")"
key="$4"
audit="$(realpath -e -- "$5")"
shift 5
[[ "$org" =~ ^[1-9][0-9]{0,19}$ && -f "$report" && -d "$audit" && -d "$root" ]] || {
  echo 'invalid organization, capture report, archive directory or audit directory' >&2
  exit 2
}
[[ "$audit/" != "$root/"* && "$root/" != "$audit/"* ]] || {
  echo 'keep the archive separate from the audit directory' >&2
  exit 2
}

# Read both fields from a single generation of the protected capture report.
selection="$(jq -er '
  select(.recoveryId | strings | test("^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")) |
  select(.snapshotSha256 | strings | test("^[0-9a-f]{64}$")) |
  [.recoveryId, .snapshotSha256] | @tsv
' "$report")"
[[ "$selection" != *$'\n'* ]] || { echo 'expected one capture report' >&2; exit 2; }
IFS=$'\t' read -r id pin <<<"$selection"

# A failed or interrupted job never publishes a success report.
pending="$(mktemp -- "$audit/archive-$org-$id-XXXXXXXX.partial")"
"${DOCUMENT_BLOB_MIGRATE_BIN:-document-blob-migrate}" archive-versions "$org" "$root" "$key" "$id" "$pin" "$@" >"$pending"
receipt="${pending%.partial}.json"
ln -- "$pending" "$receipt"
unlink -- "$pending"
printf 'Verified document archives for organization %s. Receipt saved to %s\n' "$org" "$receipt"
