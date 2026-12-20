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

const findPage = async ({
  after,
  limit,
}: {
  after?: RecipeKey;
  limit: number;
}): Promise<Recipe[]> => {
  const result = after
    ? await pool.query(
        `SELECT * FROM "recipe" WHERE (created_at, id) > ($1, $2) ORDER BY created_at, id LIMIT $3`,
        [after.createdAt, after.id, limit],
      )
    : await pool.query(`SELECT * FROM "recipe" ORDER BY created_at, id LIMIT $1`, [limit]);
  return result.rows.map((row) => fromDatabaseToRecipe(row));
};

const findById = async (id: string): Promise<Recipe | null> => {
  const result = await pool.query(`SELECT * FROM "recipe" where id = $1`, [id]);
  if (result.rows.length === 0) {
    return null;
  }
  return fromDatabaseToRecipe(result.rows[0]);
};

const findAllByUserId = async (userId: string): Promise<Recipe[]> => {
  const result = await pool.query(
    `SELECT * FROM "recipe", pg_sleep(0.1 + random() * 0.4) where user_id = $1`,
    [userId],
  );
  return result.rows.map((row) => fromDatabaseToRecipe(row));
};

const findAllByUserIds = async (userIds: string[]): Promise<Recipe[]> => {
  if (userIds.length === 0) {
    return [];
  }
  const placeholders = userIds.map((_, index) => `$${index + 1}`).join(",");
  const result = await pool.query(
    `SELECT * FROM "recipe", pg_sleep(0.1 + random() * 0.4) where user_id IN (${placeholders})`,
    userIds,
  );
  return result.rows.map((row) => fromDatabaseToRecipe(row));
};

export const recipeRepository = {
  findById,
  findPage,
  findAllByUserId,
  findAllByUserIds,
};
