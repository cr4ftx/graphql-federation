-- Up Migration
ALTER TABLE "recipe" ADD PRIMARY KEY (id);
ALTER TABLE "recipe" ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now();
-- Keyset pagination orders by (created_at, id).
CREATE INDEX recipe_created_at_id_idx ON "recipe" (created_at, id);

-- Down Migration
DROP INDEX recipe_created_at_id_idx;
ALTER TABLE "recipe" DROP COLUMN created_at;
ALTER TABLE "recipe" DROP CONSTRAINT recipe_pkey;
