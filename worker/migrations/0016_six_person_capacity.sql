-- Keep existing commitments. Close legacy slots above the new cap while they drain.
UPDATE event_slots AS slot
SET capacity=6
WHERE status='open' AND capacity<>6
  AND (SELECT COALESCE(SUM(o.quantity),0) FROM event_orders AS o
       WHERE o.event_slug=slot.event_slug AND o.slot_id=slot.id
       AND (o.status IN ('PROCESSING','PAID','CONFIRMED','REFUND_PENDING')
         OR (o.status='WAITING_PAYMENT' AND o.hold_until>unixepoch())))<=6;

UPDATE event_slots SET status='closed' WHERE status='open' AND capacity<>6;

CREATE TRIGGER event_open_slot_capacity BEFORE UPDATE ON event_slots
WHEN NEW.status='open' AND NEW.capacity<>6 BEGIN
  SELECT RAISE(ABORT,'CAPACITY_LIMIT');
END;
