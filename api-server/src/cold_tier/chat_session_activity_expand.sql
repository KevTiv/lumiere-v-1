-- Older writers omit the field. Zero keeps their existing write-date fallback.
ALTER TABLE ai_chat_session
    ADD COLUMN IF NOT EXISTS last_message_micros BIGINT NOT NULL DEFAULT 0;

WITH activity AS (
    SELECT organization_id, company_id, created_by, session_key, MAX(create_date) AS last_message
    FROM ai_chat_message
    GROUP BY organization_id, company_id, created_by, session_key
)
UPDATE ai_chat_session AS session
SET last_message_micros = activity.last_message
FROM activity
WHERE session.last_message_micros = 0
    AND session.organization_id = activity.organization_id
    AND session.company_id = activity.company_id
    AND session.create_uid = activity.created_by
    AND session.session_key = activity.session_key;
