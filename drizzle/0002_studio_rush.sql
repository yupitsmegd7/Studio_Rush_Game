CREATE TABLE rooms (id TEXT PRIMARY KEY, pin TEXT NOT NULL UNIQUE, projector_token TEXT NOT NULL UNIQUE, allow_repeat INTEGER NOT NULL CHECK(allow_repeat IN (0,1)), phase TEXT NOT NULL DEFAULT 'LOBBY', current_number INTEGER NOT NULL DEFAULT 0 CHECK(current_number BETWEEN 0 AND 7), revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE participants (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, avatar INTEGER NOT NULL CHECK(avatar BETWEEN 0 AND 5), removed INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL, UNIQUE(room_id,name COLLATE NOCASE));
--> statement-breakpoint
CREATE INDEX participant_room ON participants(room_id,removed,last_seen);
--> statement-breakpoint
CREATE TABLE rounds (room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, number INTEGER NOT NULL CHECK(number BETWEEN 1 AND 7), id TEXT NOT NULL UNIQUE, phase TEXT NOT NULL, opened_at INTEGER NOT NULL, deadline_at INTEGER NOT NULL, closed_at INTEGER, winner_id TEXT REFERENCES participants(id), winning_submission_id TEXT, submission_count INTEGER NOT NULL DEFAULT 0, distributed INTEGER NOT NULL DEFAULT 0, outcome TEXT NOT NULL DEFAULT 'NO_WINNER', PRIMARY KEY(room_id,number));
--> statement-breakpoint
CREATE TABLE submissions (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, round_number INTEGER NOT NULL, round_id TEXT NOT NULL, participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE, request_key TEXT NOT NULL, answer INTEGER NOT NULL, is_correct INTEGER NOT NULL, accepted_at INTEGER NOT NULL, UNIQUE(room_id,round_number,participant_id));
--> statement-breakpoint
CREATE TABLE receipts (room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, participant_id TEXT NOT NULL, request_key TEXT NOT NULL, round_id TEXT NOT NULL, result TEXT NOT NULL, accepted_at INTEGER NOT NULL, response_time_ms INTEGER NOT NULL, PRIMARY KEY(participant_id,request_key));
--> statement-breakpoint
CREATE TABLE void_history (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, round_number INTEGER NOT NULL, previous_winner_id TEXT, previous_submission_id TEXT, voided_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE host_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, credential_tag TEXT NOT NULL);
--> statement-breakpoint
CREATE VIEW live_rooms AS SELECT r.*, g.id AS round_id, g.opened_at, g.deadline_at, CASE WHEN g.closed_at IS NOT NULL THEN g.closed_at WHEN g.phase='TIMED' AND CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)>g.deadline_at THEN g.deadline_at END AS closed_at, g.winner_id,g.submission_count,g.outcome, CASE WHEN r.phase<>'PLAY' THEN r.phase WHEN g.phase<>'TIMED' THEN g.phase WHEN CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)<g.opened_at THEN 'COUNTDOWN' WHEN CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)<=g.deadline_at THEN 'QUESTION_OPEN' ELSE 'QUESTION_LOCKED' END AS status, r.revision*4 + CASE WHEN r.phase='PLAY' AND g.phase='TIMED' AND CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)>=g.opened_at THEN CASE WHEN CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)>g.deadline_at THEN 2 ELSE 1 END ELSE 0 END AS state_version FROM rooms r LEFT JOIN rounds g ON g.room_id=r.id AND g.number=r.current_number;
--> statement-breakpoint
CREATE TRIGGER accepted_submission AFTER INSERT ON submissions BEGIN UPDATE rounds SET submission_count=submission_count+1, phase=CASE WHEN NEW.is_correct=1 THEN 'QUESTION_LOCKED' ELSE phase END, winner_id=CASE WHEN NEW.is_correct=1 THEN NEW.participant_id ELSE winner_id END, winning_submission_id=CASE WHEN NEW.is_correct=1 THEN NEW.id ELSE winning_submission_id END, closed_at=CASE WHEN NEW.is_correct=1 THEN NEW.accepted_at ELSE closed_at END, outcome=CASE WHEN NEW.is_correct=1 THEN 'WINNER' ELSE outcome END WHERE id=NEW.round_id; INSERT INTO receipts SELECT NEW.room_id,NEW.participant_id,NEW.request_key,NEW.round_id,CASE WHEN NEW.is_correct=1 THEN 'WON' ELSE 'INCORRECT' END,NEW.accepted_at,NEW.accepted_at-opened_at FROM rounds WHERE id=NEW.round_id; UPDATE rooms SET revision=revision+1 WHERE id=NEW.room_id; END;
--> statement-breakpoint
CREATE TRIGGER changed_round AFTER UPDATE OF phase ON rounds WHEN NEW.phase<>OLD.phase BEGIN UPDATE rooms SET revision=revision+1 WHERE id=NEW.room_id; END;
--> statement-breakpoint
CREATE TRIGGER new_player AFTER INSERT ON participants BEGIN UPDATE rooms SET revision=revision+1 WHERE id=NEW.room_id; END;
--> statement-breakpoint
CREATE TRIGGER removed_player AFTER UPDATE OF removed,avatar ON participants WHEN NEW.removed<>OLD.removed OR NEW.avatar<>OLD.avatar BEGIN UPDATE rooms SET revision=revision+1 WHERE id=NEW.room_id; END;
--> statement-breakpoint
CREATE INDEX expiring_rooms ON rooms(expires_at);
