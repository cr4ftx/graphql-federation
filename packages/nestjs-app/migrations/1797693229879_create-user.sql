-- Up Migration
CREATE TABLE "user" (id UUID, first_name TEXT, last_name TEXT);

-- Down Migration
DROP TABLE "user";
