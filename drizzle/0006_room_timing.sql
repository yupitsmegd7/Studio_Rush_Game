ALTER TABLE rooms ADD COLUMN reading_seconds INTEGER NOT NULL DEFAULT 10 CHECK(reading_seconds BETWEEN 0 AND 120);
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN answer_seconds INTEGER NOT NULL DEFAULT 30 CHECK(answer_seconds BETWEEN 1 AND 600);
