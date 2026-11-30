ALTER TABLE event_payment_attempts ADD COLUMN failed_at INTEGER;
ALTER TABLE event_payment_attempts ADD COLUMN failure_reason TEXT;
