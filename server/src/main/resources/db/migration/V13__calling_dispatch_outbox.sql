-- Immutable business correlation stays on the V5 attempt. The dispatch id is its primary key.
ALTER TABLE call_attempts ADD CONSTRAINT uq_attempt_dispatch
    UNIQUE (id, merchant_id, call_session_id, idempotency_key);

CREATE TABLE call_dispatches (
    attempt_id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL,
    session_id UUID NOT NULL,
    request_key VARCHAR(128) NOT NULL,
    provider_account VARCHAR(32) NOT NULL,
    dispatch_mode VARCHAR(16) NOT NULL CHECK (dispatch_mode IN ('LIVE','DRY_RUN','SANDBOX')),
    payload_digest VARCHAR(80) NOT NULL,
    order_version BIGINT NOT NULL,
    state VARCHAR(16) NOT NULL CHECK (state IN
        ('READY','CLAIMED','IN_FLIGHT','UNKNOWN','CHECKING','ACCEPTED','REJECTED','CANCELLED','REVIEW')),
    lease_token UUID,
    due_at TIMESTAMP WITH TIME ZONE,
    checks INTEGER NOT NULL DEFAULT 0 CHECK (checks BETWEEN 0 AND 3),
    reason VARCHAR(48) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (attempt_id, merchant_id, session_id, request_key)
        REFERENCES call_attempts(id, merchant_id, call_session_id, idempotency_key) ON DELETE CASCADE,
    UNIQUE (merchant_id, provider_account, request_key),
    CHECK ((state IN ('CLAIMED','IN_FLIGHT','CHECKING')) = (lease_token IS NOT NULL)),
    CHECK ((state IN ('READY','CLAIMED','IN_FLIGHT','UNKNOWN','CHECKING')) = (due_at IS NOT NULL))
);
CREATE INDEX idx_dispatch_due ON call_dispatches(due_at, attempt_id);
CREATE INDEX idx_dispatch_review ON call_dispatches(merchant_id, state, updated_at);
CREATE INDEX idx_dispatch_session ON call_dispatches(session_id, state);
