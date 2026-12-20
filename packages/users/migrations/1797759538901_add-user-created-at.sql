-- Up Migration
ALTER TABLE "user" ADD PRIMARY KEY (id);
-- Millisecond precision: cursors carry the timestamp as a JS Date, which would truncate
-- microseconds and make the keyset comparison return the cursor's own row again.
ALTER TABLE "user" ADD COLUMN created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now();
-- Keyset pagination orders by (created_at, id).
CREATE INDEX user_created_at_id_idx ON "user" (created_at, id);

-- Down Migration
DROP INDEX user_created_at_id_idx;
ALTER TABLE "user" DROP COLUMN created_at;
ALTER TABLE "user" DROP CONSTRAINT user_pkey;
