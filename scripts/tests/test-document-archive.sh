#!/usr/bin/env bash
# End-to-end scheduler fixture. Only the local, temporary backup is read.
set -euo pipefail
umask 077
script="$(dirname "$0")/../archive-document-versions.sh"
bin="${DOCUMENT_BLOB_MIGRATE_BIN:-document-blob-migrate}"
base="$(mktemp -d)"
trap 'rm -rf -- "$base"' EXIT
mkdir -p "$base"/{archives,backup,audit,live/org-7/eu}
openssl rand -hex 32 > "$base/key"
key=org-7/eu/11111111111111111111111111111111
printf 'discarded file' > "$base/live/$key.bin"
read -r digest _ < <(sha256sum "$base/live/$key.bin")
cat > "$base/live/$key.meta.json" <<JSON
{"organizationId":7,"companyId":9,"objectKey":"$key","completed":true,
 "createdBy":"$(printf '%064d' 1)","actualSize":14,"actualChecksum":"$digest"}
JSON
cat > "$base/references" <<JSON
[{"kind":"discarded_document","recordId":"1","key":"$key.bin","sha256":"$digest"},
 {"kind":"document_version","recordId":"2","key":"$key.bin","sha256":"$digest"}]
JSON
"$bin" backup "$base/live" "$base/references" test --writers-fenced --local-backup "$base/backup" > "$base/report"
schedule() {
  bash "$script" 7 "$base/report" "$base/archives" "$base/key" "$base/audit" --local-backup "$base/backup"
}
schedule
schedule
# Reruns must produce fresh receipts with the same verified ciphertext.
pin="$(jq -ser 'select(length == 2) | [.[].versions[0].archiveSha256] | unique | select(length == 1) | .[0]' "$base"/audit/*.json)"
mv "$base/backup" "$base/offline"
"$bin" check-archive 7 "$base/archives" "$base/key" 2 "$pin" >/dev/null
"$bin" restore-archive "$base/restore" 7 "$base/archives" "$base/key" 2 "$pin" >/dev/null
cmp "$base/live/$key.bin" "$base/restore/$key.bin"
cmp "$base/live/$key.meta.json" "$base/restore/$key.meta.json"
if schedule 2>/dev/null; then
  echo 'Missing backup accepted' >&2
  exit 1
fi
successes=("$base"/audit/*.json)
[[ ${#successes[@]} == 2 ]]
echo 'Document archive schedule, idempotency, recovery and failure reporting passed'
