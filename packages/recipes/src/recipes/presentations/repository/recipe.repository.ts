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

// findPage for one user's recipes.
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
    `SELECT * FROM "recipe" WHERE ${conditions.join(" AND ")} ORDER BY created_at ${direction}, id ${direction} LIMIT $${values.length}`,
    values,
  );
  return result.rows.map((row) => fromDatabaseToRecipe(row));
};

// The first page of each user's recipes in one query. LATERAL walks the (user_id, created_at, id)
// index per user and stops at `limit`; a ROW_NUMBER window would read every recipe of the batch's
// users (~7,500 for 100) to keep 2,000.
const findFirstPagesByUserIds = async (
  userIds: readonly string[],
  { limit, inverted }: Pick<PageArgs, "limit" | "inverted">,
): Promise<Recipe[]> => {
  const direction = inverted ? "DESC" : "ASC";
  const result = await pool.query(
    `SELECT page.* FROM unnest($1::uuid[]) AS batch(user_id)
    CROSS JOIN LATERAL (
      SELECT * FROM "recipe"
      WHERE recipe.user_id = batch.user_id
      ORDER BY created_at ${direction}, id ${direction}
      LIMIT $2
    ) page
    ORDER BY page.user_id, page.created_at ${direction}, page.id ${direction}`,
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
