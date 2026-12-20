import { resolveCursorConnection } from "@pothos/plugin-relay";
// Not graphql's GraphQLError: under vitest it can load a second copy of graphql (ESM vs CJS),
// Yoga's instanceof check fails and the message is masked as "Unexpected error.".
import { createGraphQLError } from "graphql-yoga";

import type { Recipe } from "../domain/recipe.js";
import { type RecipeKey, recipeRepository } from "../repository/recipe.repository.js";
import { builder } from "./builder.js";
import { getFirstPageLoader } from "./dataloader.context.js";

const encodeCursor = ({ createdAt, id }: Recipe): string =>
  Buffer.from(JSON.stringify([createdAt.toISOString(), id])).toString("base64url");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const decodeCursor = (cursor: string): RecipeKey => {
  let key: unknown;
  try {
    key = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    throw createGraphQLError("Invalid cursor");
  }
  if (!Array.isArray(key) || typeof key[0] !== "string" || typeof key[1] !== "string") {
    throw createGraphQLError("Invalid cursor");
  }
  const createdAt = new Date(key[0]);
  // Checked here, or Postgres rejects the value and the client gets a masked error.
  if (Number.isNaN(createdAt.getTime()) || !UUID.test(key[1])) {
    throw createGraphQLError("Invalid cursor");
  }
  return { createdAt, id: key[1] };
};

const RecipeRef = builder.objectRef<Recipe>("Recipe");

// Shared by Query.recipes and User.recipes: same edges, same subgraph, so one type composes.
const RecipeConnectionRef = builder.connectionObject(
  { type: RecipeRef, name: "RecipeConnection" },
  { name: "RecipeEdge" },
);

const UserRef = builder.externalRef("User", builder.selection<{ id: string }>("id")).implement({
  externalFields: (t) => ({
    id: t.id(),
  }),
  fields: (t) => ({
    recipes: t.connection(
      {
        type: RecipeRef,
        resolve: (user, args) =>
          resolveCursorConnection<Promise<Recipe[]>>(
            { args, toCursor: encodeCursor },
            ({ after, before, limit, inverted }) => {
              // A cursor belongs to one user, so only cursorless first pages are batched.
              if (process.env.DATA_LOADER === "true" && !after && !before) {
                return getFirstPageLoader({ limit, inverted }).load(user.id);
              }
              return recipeRepository.findPageByUserId(user.id, {
                limit,
                inverted,
                ...(after && { after: decodeCursor(after) }),
                ...(before && { before: decodeCursor(before) }),
              });
            },
          ),
      },
      RecipeConnectionRef,
    ),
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
            { args, toCursor: encodeCursor },
            ({ after, before, limit, inverted }) =>
              recipeRepository.findPage({
                limit,
                inverted,
                ...(after && { after: decodeCursor(after) }),
                ...(before && { before: decodeCursor(before) }),
              }),
          ),
      },
      RecipeConnectionRef,
    ),
  }),
});
