import path from "path";

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { FastifyInstance } from "fastify";
import { runner } from "node-pg-migrate";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ALICE_ID = "00000000-0000-0000-0000-00000000a11c";
const BOB_ID = "00000000-0000-0000-0000-000000000b0b";
const CURRY_ID = "00000000-0000-0000-0000-0000000c0001";
const PANCAKES_ID = "00000000-0000-0000-0000-0000000c0002";
const SALAD_ID = "00000000-0000-0000-0000-0000000c0003";
const CURRY_CREATED_AT = "2026-01-01T10:00:00.000Z";
const PANCAKES_CREATED_AT = "2026-01-02T08:30:00.000Z";
const SALAD_CREATED_AT = "2026-01-03T12:00:00.000Z";

let container: StartedPostgreSqlContainer;
let app: FastifyInstance;

const graphql = async (query: string, variables?: Record<string, unknown>) => {
  const response = await app.inject({
    method: "POST",
    url: "/graphql",
    payload: { query, variables },
  });
  return response.json();
};

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:18.2").start();
  await runner({
    databaseUrl: container.getConnectionUri(),
    dir: path.join(import.meta.dirname, "../migrations"),
    migrationsTable: "pgmigrations",
    direction: "up",
    log: () => {},
  });

  const client = new pg.Client({ connectionString: container.getConnectionUri() });
  await client.connect();
  await client.query(
    `INSERT INTO "recipe" (id, title, description, user_id, ingredients, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
    [CURRY_ID, "Alice's Curry", "Spicy", ALICE_ID, ["Chicken", "Curry Powder"], CURRY_CREATED_AT],
  );
  await client.query(
    `INSERT INTO "recipe" (id, title, description, user_id, ingredients, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
    [PANCAKES_ID, "Bob's Pancakes", null, BOB_ID, ["Flour", "Eggs"], PANCAKES_CREATED_AT],
  );
  await client.query(
    `INSERT INTO "recipe" (id, title, description, user_id, ingredients, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
    [SALAD_ID, "Alice's Salad", null, ALICE_ID, ["Lettuce"], SALAD_CREATED_AT],
  );
  await client.end();

  // The pool is created when the module loads, so the env must be set before importing the app.
  process.env.DATABASE_URL = container.getConnectionUri();
  const { buildApp } = await import("../src/app.js");
  app = buildApp();
}, 120_000);

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await app?.close();
  await container?.stop();
});

describe("recipes subgraph", () => {
  it("returns null for an unknown recipe id", async () => {
    const result = await graphql(
      `query ($id: String!) {
        recipe(id: $id) { id }
      }`,
      { id: "00000000-0000-0000-0000-000000000000" },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.recipe).toBeNull();
  });

  it("returns a recipe by id", async () => {
    const result = await graphql(
      `query ($id: String!) {
        recipe(id: $id) { id title description ingredients userId creationDate }
      }`,
      { id: CURRY_ID },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.recipe).toEqual({
      id: CURRY_ID,
      title: "Alice's Curry",
      description: "Spicy",
      ingredients: ["Chicken", "Curry Powder"],
      userId: ALICE_ID,
      creationDate: CURRY_CREATED_AT,
    });
  });

  it("returns the first page of recipes, oldest first", async () => {
    const result = await graphql(`{
      recipes(first: 1) {
        edges { cursor node { id title } }
        pageInfo { hasNextPage endCursor }
      }
    }`);

    expect(result.errors).toBeUndefined();
    const { edges, pageInfo } = result.data.recipes;
    expect(edges).toEqual([
      { cursor: expect.any(String), node: { id: CURRY_ID, title: "Alice's Curry" } },
    ]);
    expect(pageInfo).toEqual({ hasNextPage: true, endCursor: edges[0].cursor });
  });

  it("returns the page after a cursor", async () => {
    const query = `query ($after: String) {
      recipes(first: 1, after: $after) {
        edges { node { id } }
        pageInfo { hasNextPage endCursor }
      }
    }`;
    const first = await graphql(query);
    const second = await graphql(query, { after: first.data.recipes.pageInfo.endCursor });

    expect(second.errors).toBeUndefined();
    expect(second.data.recipes.edges).toEqual([{ node: { id: PANCAKES_ID } }]);
    expect(second.data.recipes.pageInfo.hasNextPage).toBe(true);
  });

  it("pages backwards with last and before", async () => {
    const query = `query ($before: String) {
      recipes(last: 1, before: $before) {
        edges { node { id } }
        pageInfo { hasPreviousPage startCursor }
      }
    }`;
    const last = await graphql(query);
    const previous = await graphql(query, { before: last.data.recipes.pageInfo.startCursor });

    expect(last.errors).toBeUndefined();
    expect(last.data.recipes.edges).toEqual([{ node: { id: SALAD_ID } }]);
    expect(last.data.recipes.pageInfo.hasPreviousPage).toBe(true);
    expect(previous.data.recipes.edges).toEqual([{ node: { id: PANCAKES_ID } }]);
    expect(previous.data.recipes.pageInfo.hasPreviousPage).toBe(true);
  });

  it.each([
    ["not base64 JSON", "nope"],
    ["the wrong shape", Buffer.from(JSON.stringify({ id: CURRY_ID })).toString("base64url")],
    ["an invalid date", Buffer.from(JSON.stringify(["soon", CURRY_ID])).toString("base64url")],
    [
      "an invalid id",
      Buffer.from(JSON.stringify(["2026-01-01T10:00:00.000Z", "1"])).toString("base64url"),
    ],
  ])("rejects a cursor that is %s", async (_, after) => {
    const result = await graphql(
      `query ($after: String) { recipes(after: $after) { edges { node { id } } } }`,
      { after },
    );

    expect(result.errors).toEqual([expect.objectContaining({ message: "Invalid cursor" })]);
  });

  it("references the recipe's author as a User entity", async () => {
    const result = await graphql(
      `query ($id: String!) {
        recipe(id: $id) { user { __typename id } }
      }`,
      { id: CURRY_ID },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.recipe.user).toEqual({ __typename: "User", id: ALICE_ID });
  });

  it("resolves Recipe entities by id", async () => {
    const result = await graphql(
      `query ($representations: [_Any!]!) {
        _entities(representations: $representations) {
          ... on Recipe { id title }
        }
      }`,
      {
        representations: [
          { __typename: "Recipe", id: PANCAKES_ID },
          { __typename: "Recipe", id: "00000000-0000-0000-0000-000000000000" },
        ],
      },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data._entities).toEqual([{ id: PANCAKES_ID, title: "Bob's Pancakes" }, null]);
  });

  const userRecipes = (representations: string[], args: string) =>
    graphql(
      `query ($representations: [_Any!]!) {
        _entities(representations: $representations) {
          ... on User {
            id
            recipes(${args}) {
              edges { cursor node { id } }
              pageInfo { hasNextPage hasPreviousPage startCursor endCursor }
            }
          }
        }
      }`,
      { representations: representations.map((id) => ({ __typename: "User", id })) },
    );

  describe.each(["false", "true"])("User.recipes (DATA_LOADER=%s)", (dataLoader) => {
    beforeEach(() => {
      vi.stubEnv("DATA_LOADER", dataLoader);
    });

    it("returns the first page of each user's recipes, oldest first", async () => {
      const result = await userRecipes([ALICE_ID, BOB_ID], "first: 1");

      expect(result.errors).toBeUndefined();
      const [alice, bob] = result.data._entities;
      expect(alice.recipes.edges).toEqual([{ cursor: expect.any(String), node: { id: CURRY_ID } }]);
      expect(alice.recipes.pageInfo).toEqual({
        hasNextPage: true,
        hasPreviousPage: false,
        startCursor: alice.recipes.edges[0].cursor,
        endCursor: alice.recipes.edges[0].cursor,
      });
      expect(bob.recipes.edges).toEqual([
        { cursor: expect.any(String), node: { id: PANCAKES_ID } },
      ]);
      expect(bob.recipes.pageInfo.hasNextPage).toBe(false);
    });

    it("returns the page after a user's cursor", async () => {
      const first = await userRecipes([ALICE_ID], "first: 1");
      const cursor = first.data._entities[0].recipes.pageInfo.endCursor;
      const result = await userRecipes([ALICE_ID], `first: 1, after: "${cursor}"`);

      expect(result.errors).toBeUndefined();
      const { edges, pageInfo } = result.data._entities[0].recipes;
      expect(edges).toEqual([{ cursor: expect.any(String), node: { id: SALAD_ID } }]);
      expect(pageInfo).toMatchObject({ hasNextPage: false, hasPreviousPage: true });
    });

    it("returns the last page of a user's recipes", async () => {
      const result = await userRecipes([ALICE_ID, BOB_ID], "last: 1");

      expect(result.errors).toBeUndefined();
      const [alice, bob] = result.data._entities;
      expect(alice.recipes.edges).toEqual([{ cursor: expect.any(String), node: { id: SALAD_ID } }]);
      expect(alice.recipes.pageInfo.hasPreviousPage).toBe(true);
      expect(bob.recipes.edges).toEqual([
        { cursor: expect.any(String), node: { id: PANCAKES_ID } },
      ]);
      expect(bob.recipes.pageInfo.hasPreviousPage).toBe(false);
    });
  });

  it("loads every user's first page in one query with DATA_LOADER=true", async () => {
    vi.stubEnv("DATA_LOADER", "true");
    const { pool } = await import("../src/recipes/presentations/repository/database.js");
    const query = vi.spyOn(pool, "query");

    try {
      const result = await userRecipes([ALICE_ID, BOB_ID], "first: 1");

      expect(result.errors).toBeUndefined();
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      query.mockRestore();
    }
  });
});
