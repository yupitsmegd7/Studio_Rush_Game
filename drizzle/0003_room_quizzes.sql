-- Widen the round counters without replacing the rooms table or its dependent records.
DROP VIEW live_rooms;
--> statement-breakpoint
DROP TRIGGER accepted_submission;
--> statement-breakpoint
DROP TRIGGER changed_round;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN new_number INTEGER NOT NULL DEFAULT 0 CHECK(new_number BETWEEN 0 AND 100);
--> statement-breakpoint
UPDATE rooms SET new_number=current_number;
--> statement-breakpoint
ALTER TABLE rooms DROP COLUMN current_number;
--> statement-breakpoint
ALTER TABLE rooms RENAME COLUMN new_number TO current_number;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN question_count INTEGER NOT NULL DEFAULT 7 CHECK(question_count BETWEEN 1 AND 100);
--> statement-breakpoint
CREATE TABLE rounds_wide (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK(number BETWEEN 1 AND 100),
  id TEXT NOT NULL UNIQUE, phase TEXT NOT NULL, opened_at INTEGER NOT NULL, deadline_at INTEGER NOT NULL,
  closed_at INTEGER, winner_id TEXT REFERENCES participants(id), winning_submission_id TEXT,
  submission_count INTEGER NOT NULL DEFAULT 0, distributed INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL DEFAULT 'NO_WINNER', PRIMARY KEY(room_id,number)
);
--> statement-breakpoint
INSERT INTO rounds_wide (room_id,number,id,phase,opened_at,deadline_at,closed_at,winner_id,winning_submission_id,submission_count,distributed,outcome)
SELECT room_id,number,id,phase,opened_at,deadline_at,closed_at,winner_id,winning_submission_id,submission_count,distributed,outcome FROM rounds;
--> statement-breakpoint
DROP TABLE rounds;
--> statement-breakpoint
ALTER TABLE rounds_wide RENAME TO rounds;
--> statement-breakpoint
CREATE TABLE room_questions (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK(number BETWEEN 1 AND 100),
  question_id TEXT NOT NULL, topic TEXT NOT NULL, prompt TEXT NOT NULL, options TEXT NOT NULL,
  correct INTEGER NOT NULL CHECK(correct BETWEEN 0 AND 3), explanation TEXT NOT NULL,
  PRIMARY KEY(room_id,number)
);
--> statement-breakpoint
CREATE INDEX correct_scores ON submissions(room_id,participant_id,accepted_at) WHERE is_correct=1;
--> statement-breakpoint
CREATE VIEW live_rooms AS
SELECT r.*, g.id AS round_id,g.opened_at,g.deadline_at,
  CASE WHEN g.closed_at IS NOT NULL THEN g.closed_at WHEN g.phase='TIMED' AND g.deadline_at<t.now_ms THEN g.deadline_at END AS closed_at,
  g.winner_id,g.winning_submission_id,g.submission_count,g.outcome,
  CASE WHEN r.phase<>'PLAY' THEN r.phase WHEN g.phase<>'TIMED' THEN g.phase
       WHEN t.now_ms<g.opened_at THEN 'COUNTDOWN' WHEN t.now_ms<=g.deadline_at THEN 'QUESTION_OPEN' ELSE 'QUESTION_LOCKED' END AS status,
  r.revision*4 + CASE WHEN r.phase='PLAY' AND g.phase='TIMED' AND t.now_ms>=g.opened_at
                      THEN CASE WHEN t.now_ms>g.deadline_at THEN 2 ELSE 1 END ELSE 0 END AS state_version
FROM rooms r LEFT JOIN rounds g ON g.room_id=r.id AND g.number=r.current_number
CROSS JOIN (SELECT CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER) AS now_ms) t;
--> statement-breakpoint
CREATE TRIGGER changed_round AFTER UPDATE OF phase ON rounds WHEN NEW.phase<>OLD.phase
BEGIN UPDATE rooms SET revision=revision+1 WHERE id=NEW.room_id; END;
--> statement-breakpoint
CREATE TRIGGER accepted_submission AFTER INSERT ON submissions BEGIN
  UPDATE rounds SET submission_count=submission_count+1 WHERE id=NEW.round_id;
  UPDATE rounds SET winner_id=NEW.participant_id,winning_submission_id=NEW.id,outcome='WINNER'
    WHERE id=NEW.round_id AND winner_id IS NULL AND NEW.is_correct=1
      AND ((SELECT allow_repeat FROM rooms WHERE id=NEW.room_id)=1
        OR NOT EXISTS(SELECT 1 FROM rounds WHERE room_id=NEW.room_id AND winner_id=NEW.participant_id));
  INSERT INTO receipts(room_id,participant_id,request_key,round_id,result,accepted_at,response_time_ms)
    SELECT NEW.room_id,NEW.participant_id,NEW.request_key,NEW.round_id,
      CASE WHEN winning_submission_id=NEW.id THEN 'WON' WHEN NEW.is_correct=1 THEN 'CORRECT' ELSE 'INCORRECT' END,
      NEW.accepted_at,NEW.accepted_at-opened_at FROM rounds WHERE id=NEW.round_id;
  UPDATE rooms SET revision=revision+1 WHERE id=NEW.room_id;
END;
