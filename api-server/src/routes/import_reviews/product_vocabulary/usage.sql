-- Aggregate once per scope, never once per active term. The current snapshot
-- contains at most 100 entries. Count each review row once per exact alias.
WITH active AS (
    SELECT entry->>'term' AS term, entry->>'productId' AS product
    FROM lumiere_platform.import_product_vocabulary v
    CROSS JOIN LATERAL jsonb_array_elements(v.entries) entry
    WHERE v.organization_id=$1::text::numeric AND v.company_id=$2::text::numeric AND v.revision=$3
), published AS (
    SELECT a.term, a.product, max(v.revision) AS since
    FROM active a
    JOIN lumiere_platform.import_product_vocabulary v
      ON v.organization_id=$1::text::numeric AND v.company_id=$2::text::numeric
     AND v.product_id IS NOT NULL AND v.term=a.term AND v.product_id::text=a.product
    GROUP BY a.term, a.product
), completed AS (
    SELECT item_id, source_revision
    FROM lumiere_platform.module_backfill_record
    WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND module='sales'
    UNION
    SELECT m.item_id, m.source_revision
    FROM lumiere_platform.module_backfill_review_match m
    JOIN lumiere_platform.module_backfill_record r
      ON r.organization_id=m.organization_id AND r.company_id=m.company_id AND r.id=m.record_id
    WHERE m.organization_id=$1::text::numeric AND m.company_id=$2::text::numeric AND r.module='sales'
), prepared AS (
    SELECT DISTINCT r.batch_id, t.product_vocabulary_revision AS pinned
    FROM lumiere_platform.import_task_review r
    JOIN lumiere_platform.import_task t USING (organization_id, company_id, actor_identity, request_id)
    WHERE r.organization_id=$1::text::numeric AND r.company_id=$2::text::numeric
      AND NOT r.from_inspection AND t.product_vocabulary_revision IS NOT NULL
), evidence AS (
    SELECT i.id, i.revision, i.state, p.pinned, i.source_json->'productVocabulary' AS suggestion
    FROM lumiere_platform.import_review_item i
    JOIN prepared p ON p.batch_id=i.batch_id AND p.pinned::text=i.source_json->'productVocabulary'->>'revision'
    WHERE i.organization_id=$1::text::numeric AND i.company_id=$2::text::numeric
      AND i.source_json ? 'productVocabulary'
), counted AS (
    SELECT e.id, e.revision, e.state, e.pinned, term, e.suggestion->>'productId' AS product
    FROM evidence e
    CROSS JOIN LATERAL (SELECT DISTINCT jsonb_array_elements_text(e.suggestion->'terms') AS term) terms
)
SELECT p.term, p.product, count(c.id) AS review_rows,
       count(c.id) FILTER (
           WHERE c.pinned >= p.since AND c.state <> 'excluded' AND d.item_id IS NULL
       ) AS draft_rows
FROM published p
LEFT JOIN counted c ON c.term=p.term AND c.product=p.product
LEFT JOIN completed d ON d.item_id=c.id AND d.source_revision=c.revision
GROUP BY p.term, p.product
ORDER BY p.term, p.product
