import type { Recipe } from "../domain/recipe.js";
import { pool } from "./database.js";

const fromDatabaseToRecipe = (row: any): Recipe => ({
  id: row.id,
  title: row.title,
  description: row.description,
  ingredients: row.ingredients,
  userId: row.user_id,
  createdAt: row.created_at,
});

export type RecipeKey = Pick<Recipe, "createdAt" | "id">;

export type PageArgs = {
  after?: RecipeKey;
  before?: RecipeKey;
  limit: number;
  inverted: boolean;
};

// Keyset pagination over (created_at, id). `inverted` reads backwards from `before`, as
// Relay's `last` needs; rows then come newest first and the caller reverses them.
const findPage = async ({ after, before, limit, inverted }: PageArgs): Promise<Recipe[]> => {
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
    `SELECT * FROM "recipe" ${where} ORDER BY created_at ${direction}, id ${direction} LIMIT $${values.length}`,
    values,
  );
  return result.rows.map((row) => fromDatabaseToRecipe(row));
};

const findById = async (id: string): Promise<Recipe | null> => {
  const result = await pool.query(`SELECT * FROM "recipe" where id = $1`, [id]);
  if (result.rows.length === 0) {
    return null;
  }
  return fromDatabaseToRecipe(result.rows[0]);
};

// findPage for one user's recipes, with the pg_sleep that simulates a slow database.
const findPageByUserId = async (
  userId: string,
  { after, before, limit, inverted }: PageArgs,
): Promise<Recipe[]> => {
  const conditions = ["user_id = $1"];
  const values: unknown[] = [userId];
  if (after) {
    values.push(after.createdAt, after.id);
    conditions.push(`(created_at, id) > ($${values.length - 1}, $${values.length})`);
  }
  if (before) {
    values.push(before.createdAt, before.id);
    conditions.push(`(created_at, id) < ($${values.length - 1}, $${values.length})`);
  }
  values.push(limit);
  const direction = inverted ? "DESC" : "ASC";
  const result = await pool.query(
    `SELECT * FROM "recipe", pg_sleep(0.1 + random() * 0.4) WHERE ${conditions.join(" AND ")} ORDER BY created_at ${direction}, id ${direction} LIMIT $${values.length}`,
    values,
  );
  return result.rows.map((row) => fromDatabaseToRecipe(row));
};

// The first page of each user's recipes in one query. ROW_NUMBER rather than a LATERAL join:
// with no index on user_id, LATERAL would scan the table once per user, this scans it once.
const findFirstPagesByUserIds = async (
  userIds: readonly string[],
  { limit, inverted }: Pick<PageArgs, "limit" | "inverted">,
): Promise<Recipe[]> => {
  const direction = inverted ? "DESC" : "ASC";
  const result = await pool.query(
    `SELECT * FROM (
      SELECT recipe.*, ROW_NUMBER() OVER (
        PARTITION BY user_id ORDER BY created_at ${direction}, id ${direction}
      ) AS rank
      FROM "recipe", pg_sleep(0.1 + random() * 0.4)
      WHERE user_id = ANY($1::uuid[])
    ) ranked WHERE rank <= $2 ORDER BY user_id, rank`,
    [userIds, limit],
  );
  return result.rows.map((row) => fromDatabaseToRecipe(row));
};

export const recipeRepository = {
  findById,
  findPage,
  findPageByUserId,
  findFirstPagesByUserIds,
};
