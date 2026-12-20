import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Federation, startFederation } from "./harness.js";

const ALICE_ID = "00000000-0000-0000-0000-00000000a11c";
const BOB_ID = "00000000-0000-0000-0000-000000000b0b";
const CAROL_ID = "00000000-0000-0000-0000-0000000ca201";
const CURRY_ID = "00000000-0000-0000-0000-0000000c0001";
const PANCAKES_ID = "00000000-0000-0000-0000-0000000c0002";

let federation: Federation;

beforeAll(async () => {
  federation = await startFederation({
    users: async (client) => {
      await client.query(
        `INSERT INTO "user" (id, first_name, last_name, created_at)
         VALUES ($1, 'Alice', 'Liddell', '2026-01-01'),
                ($2, 'Bob', 'Builder', '2026-01-02'),
                ($3, 'Carol', 'Danvers', '2026-01-03')`,
        [ALICE_ID, BOB_ID, CAROL_ID],
      );
    },
    recipes: async (client) => {
      await client.query(
        `INSERT INTO "recipe" (id, title, user_id, ingredients, created_at)
         VALUES ($1, 'Curry', $2, '{Chicken}', '2026-01-01'),
                ($3, 'Pancakes', $4, '{Flour}', '2026-01-02')`,
        [CURRY_ID, ALICE_ID, PANCAKES_ID, BOB_ID],
      );
    },
  });
});

afterAll(async () => {
  await federation?.stop();
});

describe("federation through the router", () => {
  it("resolves a recipe's user from the users subgraph", async () => {
    const result = await federation.graphql(
      `{ recipes { edges { node { title user { firstName lastName } } } } }`,
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.recipes.edges).toEqual([
      { node: { title: "Curry", user: { firstName: "Alice", lastName: "Liddell" } } },
      { node: { title: "Pancakes", user: { firstName: "Bob", lastName: "Builder" } } },
    ]);
  });

  it("resolves a user's recipes from the recipes subgraph", async () => {
    const result = await federation.graphql(
      `{ users { edges { node { firstName recipes { edges { node { title } } } } } } }`,
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.users.edges).toEqual([
      { node: { firstName: "Alice", recipes: { edges: [{ node: { title: "Curry" } }] } } },
      { node: { firstName: "Bob", recipes: { edges: [{ node: { title: "Pancakes" } }] } } },
      { node: { firstName: "Carol", recipes: { edges: [] } } },
    ]);
  });

  it("pages users and resolves each page's recipes", async () => {
    const query = `query ($after: String) {
      users(first: 2, after: $after) {
        edges { node { firstName recipes(first: 10) { edges { node { title } } } } }
        pageInfo { hasNextPage endCursor }
      }
    }`;

    const first = await federation.graphql(query);
    const second = await federation.graphql(query, {
      after: first.data.users.pageInfo.endCursor,
    });

    expect(first.errors).toBeUndefined();
    expect(first.data.users.edges).toEqual([
      { node: { firstName: "Alice", recipes: { edges: [{ node: { title: "Curry" } }] } } },
      { node: { firstName: "Bob", recipes: { edges: [{ node: { title: "Pancakes" } }] } } },
    ]);
    expect(first.data.users.pageInfo.hasNextPage).toBe(true);
    expect(second.errors).toBeUndefined();
    expect(second.data.users.edges).toEqual([
      { node: { firstName: "Carol", recipes: { edges: [] } } },
    ]);
    expect(second.data.users.pageInfo.hasNextPage).toBe(false);
  });

  it("crosses subgraph boundaries more than once in a single query", async () => {
    const result = await federation.graphql(
      `query ($id: String!) {
        recipe(id: $id) { title user { firstName recipes { edges { node { id user { lastName } } } } } }
      }`,
      { id: CURRY_ID },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.recipe).toEqual({
      title: "Curry",
      user: {
        firstName: "Alice",
        recipes: { edges: [{ node: { id: CURRY_ID, user: { lastName: "Liddell" } } }] },
      },
    });
  });

  it("batches every user lookup into a single _entities request", async () => {
    const before = federation.usersSubgraphRequests.length;

    const result = await federation.graphql(
      `{ recipes { edges { node { user { firstName } } } } }`,
    );

    expect(result.errors).toBeUndefined();
    const usersRequests = federation.usersSubgraphRequests.slice(before);
    expect(usersRequests).toHaveLength(1);
    expect(usersRequests[0]!.query).toContain("_entities");
    expect(usersRequests[0]!.variables).toEqual({
      representations: expect.arrayContaining([
        { __typename: "User", id: ALICE_ID },
        { __typename: "User", id: BOB_ID },
      ]),
    });
  });

  it("returns null without errors for an unknown recipe", async () => {
    const result = await federation.graphql(
      `query ($id: String!) {
        recipe(id: $id) { title user { firstName } }
      }`,
      { id: "00000000-0000-0000-0000-000000000000" },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.recipe).toBeNull();
  });
});
