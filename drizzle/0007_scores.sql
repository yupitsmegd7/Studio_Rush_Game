-- One immutable receipt per attempt. Keep a compact total for live standings.
CREATE INDEX room_submissions ON submissions(round_id,participant_id);
--> statement-breakpoint
CREATE INDEX room_prizes ON rounds(room_id,winner_id);
--> statement-breakpoint
CREATE INDEX room_receipts ON receipts(room_id);
--> statement-breakpoint
CREATE TABLE fast_answers (
  round_id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL UNIQUE REFERENCES submissions(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE score_totals (
  participant_id TEXT PRIMARY KEY REFERENCES participants(id) ON DELETE CASCADE,
  correct INTEGER NOT NULL,
  fastest INTEGER NOT NULL,
  elapsed INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO fast_answers
SELECT round_id,id FROM (
  SELECT id,round_id,row_number() OVER (PARTITION BY round_id ORDER BY accepted_at,rowid) AS n
  FROM submissions WHERE is_correct=1
) WHERE n=1;
--> statement-breakpoint
INSERT INTO score_totals
SELECT s.participant_id,count(*),count(f.round_id),sum(h.response_time_ms)
FROM submissions s JOIN receipts h ON h.participant_id=s.participant_id AND h.request_key=s.request_key
LEFT JOIN fast_answers f ON f.submission_id=s.id WHERE s.is_correct=1 GROUP BY s.participant_id;
--> statement-breakpoint
-- The database serializes inserts, including ties within one millisecond.
CREATE TRIGGER score_receipt AFTER INSERT ON receipts WHEN NEW.result IN ('CORRECT','WON') BEGIN
  INSERT INTO fast_answers SELECT NEW.round_id,id FROM submissions
    WHERE round_id=NEW.round_id AND participant_id=NEW.participant_id AND is_correct=1
    ON CONFLICT(round_id) DO NOTHING;
  INSERT INTO score_totals VALUES(NEW.participant_id,1,changes(),NEW.response_time_ms)
    ON CONFLICT(participant_id) DO UPDATE SET correct=correct+1,fastest=fastest+excluded.fastest,elapsed=elapsed+excluded.elapsed;
END;
--> statement-breakpoint
CREATE TRIGGER unscore_attempt BEFORE DELETE ON submissions WHEN OLD.is_correct=1 BEGIN
  UPDATE score_totals SET correct=correct-1,
    fastest=fastest-EXISTS(SELECT 1 FROM fast_answers WHERE submission_id=OLD.id),
    elapsed=elapsed-COALESCE((SELECT response_time_ms FROM receipts WHERE participant_id=OLD.participant_id AND request_key=OLD.request_key),0)
    WHERE participant_id=OLD.participant_id;
END;
