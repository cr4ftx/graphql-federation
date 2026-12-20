import { Pool } from "pg";

export const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/recipes",
  max: Number(process.env.DB_POOL_MAX ?? 1),
});
