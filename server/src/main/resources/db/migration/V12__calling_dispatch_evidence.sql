-- Existing attempts deliberately have no authenticated live dispatch snapshot.
ALTER TABLE call_attempts ADD COLUMN live_order_version BIGINT;
ALTER TABLE call_attempts ADD CONSTRAINT chk_live_order_version
    CHECK (live_order_version IS NULL OR (provider = 'VOICE_SERVICE' AND live_order_version >= 0));
