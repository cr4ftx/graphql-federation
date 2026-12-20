import type { User } from "src/domain/entities/user";
import { type UserKey, UserRepository } from "src/domain/repositories/user";

import { pool } from "../database";

const fromDatabaseToUser = (row: any): User => ({
  id: row.id,
  firstName: row.first_name,
  lastName: row.last_name,
  createdAt: row.created_at,
});

export class PostgresUserRepository extends UserRepository {
  async findById(id: string): Promise<User | null> {
    const result = await pool.query(`SELECT * FROM "user" WHERE id = $1`, [id]);
    if (result.rows.length === 0) {
      return null;
    }
    return fromDatabaseToUser(result.rows[0]);
  }

  async findPage({ after, limit }: { after?: UserKey; limit: number }): Promise<User[]> {
    const result = after
      ? await pool.query(
          `SELECT * FROM "user" WHERE (created_at, id) > ($1, $2) ORDER BY created_at, id LIMIT $3`,
          [after.createdAt, after.id, limit],
        )
      : await pool.query(`SELECT * FROM "user" ORDER BY created_at, id LIMIT $1`, [limit]);
    const milis = 10 + Math.round(Math.random() * 40);
    await new Promise((r) => setTimeout(r, milis));
    return result.rows.map(fromDatabaseToUser);
  }
}
