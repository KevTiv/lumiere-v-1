-- Existing files start in quarantine too. No approval or attachment reads
-- depend on a worker being present to set the initial state.
ALTER TABLE work.whatsapp_history
  ADD COLUMN IF NOT EXISTS scan_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (scan_status IN ('pending','clean','infected','invalid','unavailable')),
  ADD COLUMN IF NOT EXISTS scan_digest BYTEA,
  ADD COLUMN IF NOT EXISTS scanned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ocr_status TEXT NOT NULL DEFAULT 'off'
      CHECK (ocr_status IN ('off','pending','ready','empty','unavailable','invalid')),
  ADD COLUMN IF NOT EXISTS ocr_text TEXT CHECK (char_length(ocr_text) <= 16000),
  ADD COLUMN IF NOT EXISTS ocr_requested_by TEXT,
  ADD COLUMN IF NOT EXISTS ocr_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS inspection_after TIMESTAMPTZ DEFAULT now(),
  ADD COLUMN IF NOT EXISTS inspection_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS inspection_lease TEXT,
  ADD COLUMN IF NOT EXISTS inspection_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS whatsapp_history_inspection
  ON work.whatsapp_history (inspection_after, id)
  WHERE file_data IS NOT NULL AND inspection_after IS NOT NULL;

-- Use the same rule for projection, approval, handoff and byte/text reads.
-- An absent or stale digest can never release a file, even after a restore.
CREATE OR REPLACE FUNCTION work.receipt_scan(h work.whatsapp_history)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN h.file_data IS NULL THEN NULL
    WHEN h.scan_status <> 'clean' THEN h.scan_status
    WHEN h.scanned_at BETWEEN statement_timestamp() - interval '7 days' AND statement_timestamp()
         AND h.scan_digest = sha256(h.file_data) THEN 'clean'
    ELSE 'pending' END
$$;
