-- Up Migration
CREATE TABLE "group" (id UUID, name TEXT, description TEXT);

-- Down Migration
DROP TABLE "group";
