import path from "path";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Client } from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const ALICE_ID = "00000000-0000-0000-0000-00000000a11c";
const BOB_ID = "00000000-0000-0000-0000-000000000b0b";
const COOKS_GROUP_ID = "00000000-0000-0000-0000-00000000c00c";

let container: StartedPostgreSqlContainer;
let app: INestApplication;

const graphql = async (query: string, variables?: Record<string, unknown>) => {
  const response = await request(app.getHttpServer())
    .post("/graphql")
    .send({ query, variables })
    .expect(200);
  return response.body;
};

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:18.2").start();
  await runner({
    databaseUrl: container.getConnectionUri(),
    dir: path.join(__dirname, "../migrations"),
    migrationsTable: "pgmigrations",
    direction: "up",
    log: () => {},
  });

  const client = new Client({ connectionString: container.getConnectionUri() });
  await client.connect();
  await client.query(
    `INSERT INTO "user" (id, first_name, last_name, created_at) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)`,
    [
      ALICE_ID,
      "Alice",
      "Liddell",
      "2026-01-01T10:00:00.000Z",
      BOB_ID,
      "Bob",
      "Builder",
      "2026-01-02T08:30:00.000Z",
    ],
  );
  await client.query(`INSERT INTO "group" (id, name, description) VALUES ($1, $2, $3)`, [
    COOKS_GROUP_ID,
    "Cooks",
    "People who cook",
  ]);
  await client.end();

  // The pool is created when the module loads, so the env must be set before importing the app.
  process.env.DATABASE_URL = container.getConnectionUri();
  const { AppModule } = await import("../src/app.module.js");
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleFixture.createNestApplication();
  await app.init();
}, 120_000);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await app?.close();
  await container?.stop();
});

describe("users subgraph", () => {
  it("returns a user by id", async () => {
    const result = await graphql(
      `query ($id: String!) {
        user(id: $id) { id firstName lastName }
      }`,
      { id: ALICE_ID },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.user).toEqual({ id: ALICE_ID, firstName: "Alice", lastName: "Liddell" });
  });

  it("returns null for an unknown user id", async () => {
    const result = await graphql(
      `query ($id: String!) {
        user(id: $id) { id }
      }`,
      { id: "00000000-0000-0000-0000-000000000000" },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.user).toBeNull();
  });

  it("returns the first page of users, oldest first", async () => {
    const result = await graphql(`{
      users(first: 1) {
        edges { cursor node { id firstName } }
        pageInfo { hasNextPage endCursor }
      }
    }`);

    expect(result.errors).toBeUndefined();
    const { edges, pageInfo } = result.data.users;
    expect(edges).toEqual([
      { cursor: expect.any(String), node: { id: ALICE_ID, firstName: "Alice" } },
    ]);
    expect(pageInfo).toEqual({ hasNextPage: true, endCursor: edges[0].cursor });
  });

  it("returns the page after a cursor", async () => {
    const query = `query ($after: String) {
      users(first: 1, after: $after) {
        edges { node { id } }
        pageInfo { hasNextPage endCursor }
      }
    }`;
    const first = await graphql(query);
    const second = await graphql(query, { after: first.data.users.pageInfo.endCursor });

    expect(second.errors).toBeUndefined();
    expect(second.data.users.edges).toEqual([{ node: { id: BOB_ID } }]);
    expect(second.data.users.pageInfo.hasNextPage).toBe(false);
  });

  it("pages backwards with last and before", async () => {
    const query = `query ($before: String) {
      users(last: 1, before: $before) {
        edges { node { id } }
        pageInfo { hasPreviousPage startCursor }
      }
    }`;
    const last = await graphql(query);
    const previous = await graphql(query, { before: last.data.users.pageInfo.startCursor });

    expect(last.errors).toBeUndefined();
    expect(last.data.users.edges).toEqual([{ node: { id: BOB_ID } }]);
    expect(last.data.users.pageInfo.hasPreviousPage).toBe(true);
    expect(previous.data.users.edges).toEqual([{ node: { id: ALICE_ID } }]);
    expect(previous.data.users.pageInfo.hasPreviousPage).toBe(false);
  });

  it.each([
    ["not base64 JSON", "nope"],
    ["the wrong shape", Buffer.from(JSON.stringify({ id: ALICE_ID })).toString("base64url")],
    ["an invalid date", Buffer.from(JSON.stringify(["soon", ALICE_ID])).toString("base64url")],
    [
      "an invalid id",
      Buffer.from(JSON.stringify(["2026-01-01T10:00:00.000Z", "1"])).toString("base64url"),
    ],
  ])("rejects a cursor that is %s", async (_, after) => {
    const result = await graphql(
      `query ($after: String) { users(after: $after) { edges { node { id } } } }`,
      { after },
    );

    expect(result.errors).toEqual([expect.objectContaining({ message: "Invalid cursor" })]);
  });

  it("rejects a negative page size", async () => {
    const result = await graphql(`{ users(first: -1) { edges { node { id } } } }`);

    expect(result.errors).toEqual([
      expect.objectContaining({ message: 'Argument "first" must be a non-negative integer' }),
    ]);
  });

  it("lists groups, including the seeded one", async () => {
    const result = await graphql(`{ groups { id name } }`);

    expect(result.errors).toBeUndefined();
    expect(result.data.groups).toContainEqual({ id: COOKS_GROUP_ID, name: "Cooks" });
  });

  it("resolves a User entity reference", async () => {
    const result = await graphql(
      `query ($representations: [_Any!]!) {
        _entities(representations: $representations) {
          ... on User { id firstName lastName }
        }
      }`,
      { representations: [{ __typename: "User", id: ALICE_ID }] },
    );

    expect(result.errors).toBeUndefined();
    expect(result.data._entities).toEqual([
      { id: ALICE_ID, firstName: "Alice", lastName: "Liddell" },
    ]);
  });
});

const UNKNOWN_ID = "00000000-0000-0000-0000-000000000000";

const resolveUsers = (ids: string[]) =>
  graphql(
    `query ($representations: [_Any!]!) {
      _entities(representations: $representations) {
        ... on User { id firstName }
      }
    }`,
    { representations: ids.map((id) => ({ __typename: "User", id })) },
  );

describe.each(["false", "true"])("User references (DATA_LOADER=%s)", (dataLoader) => {
  it("resolves each reference in order, null for an unknown id", async () => {
    vi.stubEnv("DATA_LOADER", dataLoader);

    const result = await resolveUsers([BOB_ID, UNKNOWN_ID, ALICE_ID]);

    expect(result.errors).toBeUndefined();
    expect(result.data._entities).toEqual([
      { id: BOB_ID, firstName: "Bob" },
      null,
      { id: ALICE_ID, firstName: "Alice" },
    ]);
  });
});

it("resolves every reference of an _entities call in one query with DATA_LOADER=true", async () => {
  vi.stubEnv("DATA_LOADER", "true");
  const { pool } = await import("../src/infrastructure/repositories/database.js");
  const query = vi.spyOn(pool, "query");

  const result = await resolveUsers([ALICE_ID, BOB_ID]);

  expect(result.errors).toBeUndefined();
  expect(query).toHaveBeenCalledTimes(1);
});
