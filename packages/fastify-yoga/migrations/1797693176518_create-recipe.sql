-- Up Migration
CREATE TABLE "recipe" (
  id UUID,
  title TEXT,
  description TEXT,
  user_id UUID,
  ingredients TEXT[]
);

-- Down Migration
DROP TABLE "recipe";
