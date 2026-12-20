-- Up Migration
-- User.recipes pages by user, ordered like the keyset cursor.
CREATE INDEX recipe_user_id_created_at_id_idx ON "recipe" (user_id, created_at, id);

-- Down Migration
DROP INDEX recipe_user_id_created_at_id_idx;
