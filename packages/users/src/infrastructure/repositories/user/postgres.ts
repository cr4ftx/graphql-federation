import type { User } from "src/domain/entities/user";
import { type UserPage, UserRepository } from "src/domain/repositories/user";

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

  async findByIds(ids: readonly string[]): Promise<(User | null)[]> {
    const result = await pool.query(`SELECT * FROM "user" WHERE id = ANY($1::uuid[])`, [ids]);
    const users = new Map(result.rows.map((row) => [row.id, fromDatabaseToUser(row)]));
    return ids.map((id) => users.get(id) ?? null);
  }

  async findPage({ after, before, limit, inverted }: UserPage): Promise<User[]> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after) {
      values.push(after.createdAt, after.id);
      conditions.push(`(created_at, id) > ($${values.length - 1}, $${values.length})`);
    }
    if (before) {
      values.push(before.createdAt, before.id);
      conditions.push(`(created_at, id) < ($${values.length - 1}, $${values.length})`);
    }
    values.push(limit);
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const direction = inverted ? "DESC" : "ASC";
    const result = await pool.query(
      `SELECT * FROM "user" ${where} ORDER BY created_at ${direction}, id ${direction} LIMIT $${values.length}`,
      values,
    );
    const milis = 10 + Math.round(Math.random() * 40);
    await new Promise((r) => setTimeout(r, milis));
    return result.rows.map(fromDatabaseToUser);
  }
}
