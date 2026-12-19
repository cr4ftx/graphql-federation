import fs from "node:fs";

import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query(fs.readFileSync(new URL("./seed.sql", import.meta.url), "utf8"));
} finally {
  await client.end();
}
