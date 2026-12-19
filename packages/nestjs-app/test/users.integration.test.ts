import { execFile } from "child_process";
import path from "path";
import { promisify } from "util";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import request from "supertest";

const ALICE_ID = "00000000-0000-0000-0000-00000000a11c";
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
  // node-pg-migrate is ESM-only and jest runs CJS, so go through its CLI rather than runner().
  await promisify(execFile)(
    path.join(__dirname, "../node_modules/.bin/node-pg-migrate"),
    ["up", "--migrations-dir", path.join(__dirname, "../migrations")],
    { env: { ...process.env, DATABASE_URL: container.getConnectionUri() } },
  );

  const client = new Client({ connectionString: container.getConnectionUri() });
  await client.connect();
  await client.query(`INSERT INTO "user" (id, first_name, last_name) VALUES ($1, $2, $3)`, [
    ALICE_ID,
    "Alice",
    "Liddell",
  ]);
  await client.query(`INSERT INTO "group" (id, name, description) VALUES ($1, $2, $3)`, [
    COOKS_GROUP_ID,
    "Cooks",
    "People who cook",
  ]);
  await client.end();

  // The pool is created when the module loads, so the env must be set before importing the app.
  process.env.DATABASE_URL = container.getConnectionUri();
  // require, not import(): ts-jest runs CJS, where a dynamic import() needs --experimental-vm-modules.
  const { AppModule } = require("../src/app.module") as typeof import("../src/app.module");
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleFixture.createNestApplication();
  await app.init();
}, 120_000);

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

  it("lists users, including the seeded one", async () => {
    const result = await graphql(`{ users { id firstName } }`);

    expect(result.errors).toBeUndefined();
    expect(result.data.users).toContainEqual({ id: ALICE_ID, firstName: "Alice" });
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
