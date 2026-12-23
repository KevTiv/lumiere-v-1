-- Match the receipt, its historical detail and the saved record within a company.
-- A damaged or missing detail must invalidate the result, never lower its total.
SELECT receipt.operation_id, receipt.target_id, receipt.readback,
       to_char(receipt.verified_at AT TIME ZONE 'UTC',
               'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS verified,
       detail.journal_id::text, detail.record_id, detail.batch_id, detail.item_id,
       detail.product_id::text, detail.source_revision, sale.period_start::text AS day, sale.facts
FROM lumiere_platform.import_changeset_receipt AS receipt
LEFT JOIN lumiere_platform.import_changeset_detail AS detail
  USING (organization_id, company_id, operation_id)
LEFT JOIN lumiere_platform.module_backfill_record AS sale
  ON sale.organization_id = receipt.organization_id
 AND sale.company_id = receipt.company_id
 AND sale.id = detail.record_id
 AND sale.module = 'sales'
 AND sale.period_start = sale.period_end
 AND sale.facts->>'kind' = 'shop_sale'
WHERE COALESCE(to_jsonb(receipt)->>'operation_type','journal')='journal'
  AND receipt.organization_id = $1::text::numeric
  AND receipt.company_id = $2::text::numeric
  AND ($3::text IS NULL OR receipt.actor_identity = $3)
  AND ($4::text IS NULL OR receipt.request_id = $4)
  AND ($5::text IS NULL OR sale.period_start IS NULL OR sale.period_start >= $5::text::date)
  AND ($6::text IS NULL OR sale.period_start IS NULL OR sale.period_start <= $6::text::date)
ORDER BY receipt.operation_id, detail.record_id
LIMIT $7
