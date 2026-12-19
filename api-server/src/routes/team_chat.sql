-- Company-local chats. Only current members can read the thread or its history.
CREATE TABLE IF NOT EXISTS work.team_chats (
    organization_id text NOT NULL,
    company_id text NOT NULL,
    id bigint GENERATED ALWAYS AS IDENTITY,
    creator text NOT NULL,
    request_key text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('direct', 'group')),
    title text NOT NULL,
    initial_members text[] NOT NULL,
    members text[] NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, company_id, id),
    UNIQUE (organization_id, company_id, creator, request_key),
    CHECK (creator = ANY(members) AND cardinality(members) BETWEEN 1 AND 100),
    CHECK ((kind = 'group' AND length(title) BETWEEN 1 AND 100)
        OR (kind = 'direct' AND title = '' AND cardinality(members) = 2 AND members = initial_members))
);
-- Direct member lists are canonicalized in Rust, so either side opens the same chat.
CREATE UNIQUE INDEX IF NOT EXISTS team_direct_pair
    ON work.team_chats (organization_id, company_id, members) WHERE kind = 'direct';

CREATE TABLE IF NOT EXISTS work.team_messages (
    organization_id text NOT NULL,
    company_id text NOT NULL,
    chat_id bigint NOT NULL,
    id bigint GENERATED ALWAYS AS IDENTITY,
    author text NOT NULL,
    request_key text NOT NULL,
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
    reply_to bigint,
    sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (organization_id, company_id, chat_id, id),
    UNIQUE (organization_id, company_id, chat_id, author, request_key),
    FOREIGN KEY (organization_id, company_id, chat_id)
        REFERENCES work.team_chats (organization_id, company_id, id),
    FOREIGN KEY (organization_id, company_id, chat_id, reply_to)
        REFERENCES work.team_messages (organization_id, company_id, chat_id, id)
);
