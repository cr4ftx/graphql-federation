import { resolveCursorConnection } from "@pothos/plugin-relay";

import type { Recipe } from "../domain/recipe.js";
import { recipeRepository } from "../repository/recipe.repository.js";
import { builder } from "./builder.js";
import { getRecipeLoader as getRecipeByUserIdLoader } from "./dataloader.context.js";

const RecipeRef = builder.objectRef<Recipe>("Recipe");

const UserRef = builder.externalRef("User", builder.selection<{ id: string }>("id")).implement({
  externalFields: (t) => ({
    id: t.id(),
  }),
  fields: (t) => ({
    recipes: t.field({
      type: [RecipeRef],
      resolve: (user) => {
        if (process.env.DATA_LOADER === "true") {
          return getRecipeByUserIdLoader().load(user.id);
        }
        return recipeRepository.findAllByUserId(user.id);
      },
    }),
  }),
});

RecipeRef.implement({
  fields: (t) => ({
    id: t.exposeID("id"),
    creationDate: t.field({
      type: "DateTimeISO",
      resolve: (recipe) => recipe.createdAt,
    }),
    description: t.exposeString("description", { nullable: true }),
    ingredients: t.exposeStringList("ingredients"),
    title: t.exposeString("title"),
    userId: t.exposeString("userId"),
    user: t.field({
      type: UserRef,
      resolve: (recipe) => ({ id: recipe.userId }),
    }),
  }),
});

builder.asEntity(RecipeRef, {
  key: builder.selection<{ id: string }>("id"),
  resolveReference: ({ id }) => recipeRepository.findById(id),
});

builder.queryType({
  fields: (t) => ({
    recipe: t.field({
      type: RecipeRef,
      nullable: true,
      args: {
        id: t.arg.string({ required: true }),
      },
      resolve: (_, { id }) => recipeRepository.findById(id),
    }),
    recipes: t.connection(
      {
        type: RecipeRef,
        resolve: (_, args) =>
          resolveCursorConnection<Promise<Recipe[]>>(
            { args, toCursor: (recipe) => Buffer.from(recipe.id).toString("base64url") },
            ({ limit }) => recipeRepository.findPage({ limit }),
          ),
      },
      { name: "RecipeConnection" },
      { name: "RecipeEdge" },
    ),
  }),
});
