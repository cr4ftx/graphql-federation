-- Up Migration
ALTER TABLE "recipe" ADD PRIMARY KEY (id);
-- Millisecond precision: cursors carry the timestamp as a JS Date, which would truncate
-- microseconds and make the keyset comparison return the cursor's own row again.
ALTER TABLE "recipe" ADD COLUMN created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now();
-- Keyset pagination orders by (created_at, id).
CREATE INDEX recipe_created_at_id_idx ON "recipe" (created_at, id);

-- Down Migration
DROP INDEX recipe_created_at_id_idx;
ALTER TABLE "recipe" DROP COLUMN created_at;
ALTER TABLE "recipe" DROP CONSTRAINT recipe_pkey;
