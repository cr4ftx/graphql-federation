import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer } from "node:net";
import path from "node:path";

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { composeServices } from "@theguild/federation-composition";
import { parse } from "graphql";
import { runner } from "node-pg-migrate";
import pg from "pg";
import { GenericContainer, type StartedTestContainer, TestContainers, Wait } from "testcontainers";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const USERS_DIR = path.join(ROOT, "packages/nestjs-app");
const RECIPES_DIR = path.join(ROOT, "packages/fastify-yoga");

// Subgraphs run on the host; this is how the router container reaches them.
const HOST_FROM_CONTAINER = "host.testcontainers.internal";

export type Seed = {
  users: (client: pg.Client) => Promise<void>;
  recipes: (client: pg.Client) => Promise<void>;
};

export type GraphQLResponse = { data?: any; errors?: unknown[] };

export type GraphQLRequest = { query: string; variables?: Record<string, unknown> };

export type Federation = {
  graphql: (query: string, variables?: Record<string, unknown>) => Promise<GraphQLResponse>;
  /** Every request the router sent to the users subgraph, oldest first. */
  usersSubgraphRequests: readonly GraphQLRequest[];
  stop: () => Promise<void>;
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

const postGraphQL = async (url: string, query: string, variables?: Record<string, unknown>) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  return (await response.json()) as GraphQLResponse;
};

const waitForGraphQL = async (url: string, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const result = await postGraphQL(url, "{ __typename }");
      if (result.data) return;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) throw new Error(`${url} did not become ready in ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
};

// Sits between the router and a subgraph so tests can see the query plan's actual subgraph calls.
const startRecordingProxy = async (targetUrl: string) => {
  const requests: GraphQLRequest[] = [];
  const server = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    requests.push(JSON.parse(body) as GraphQLRequest);

    const upstream = await fetch(targetUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    res.writeHead(upstream.status, { "content-type": "application/json" });
    res.end(await upstream.text());
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as { port: number };
  return { server, port, requests };
};

const migrateAndSeed = async (
  databaseUrl: string,
  migrationsDir: string,
  seed: (client: pg.Client) => Promise<void>,
) => {
  await runner({
    databaseUrl,
    dir: migrationsDir,
    migrationsTable: "pgmigrations",
    direction: "up",
    log: () => {},
  });
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await seed(client);
  } finally {
    await client.end();
  }
};

const startSubgraph = (
  cwd: string,
  command: string,
  args: string[],
  env: Record<string, string>,
) => {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    // Own process group, so stopping also kills the node process tsx / nest spawn underneath.
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
  });
  return child;
};

const killGroup = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.pid === undefined) return resolve();
    child.once("exit", () => resolve());
    process.kill(-child.pid, "SIGTERM");
  });

export const startFederation = async (seed: Seed): Promise<Federation> => {
  const children: ChildProcess[] = [];
  let postgres: StartedPostgreSqlContainer | undefined;
  let router: StartedTestContainer | undefined;
  let usersProxy: Server | undefined;

  const stop = async () => {
    usersProxy?.close();
    await Promise.all(children.map(killGroup));
    await router?.stop();
    await postgres?.stop();
  };

  try {
    postgres = await new PostgreSqlContainer("postgres:18.2")
      .withCopyFilesToContainer([
        {
          source: path.join(ROOT, "postgres-init.sql"),
          target: "/docker-entrypoint-initdb.d/init.sql",
        },
      ])
      .start();
    const databaseUrl = (name: string) => {
      const url = new URL(postgres!.getConnectionUri());
      url.pathname = `/${name}`;
      return url.toString();
    };

    await Promise.all([
      migrateAndSeed(databaseUrl("users"), path.join(USERS_DIR, "migrations"), seed.users),
      migrateAndSeed(databaseUrl("recipes"), path.join(RECIPES_DIR, "migrations"), seed.recipes),
    ]);

    const [usersPort, recipesPort] = await Promise.all([freePort(), freePort()]);
    children.push(
      startSubgraph(USERS_DIR, "node_modules/.bin/nest", ["start"], {
        PORT: String(usersPort),
        DATABASE_URL: databaseUrl("users"),
      }),
      startSubgraph(RECIPES_DIR, "node_modules/.bin/tsx", ["src/main.ts"], {
        PORT: String(recipesPort),
        DATABASE_URL: databaseUrl("recipes"),
      }),
    );
    await Promise.all([
      waitForGraphQL(`http://localhost:${usersPort}/graphql`, 120_000),
      waitForGraphQL(`http://localhost:${recipesPort}/graphql`, 30_000),
    ]);

    const proxy = await startRecordingProxy(`http://localhost:${usersPort}/graphql`);
    usersProxy = proxy.server;

    await TestContainers.exposeHostPorts(proxy.port, recipesPort);
    const composition = composeServices([
      {
        name: "users",
        typeDefs: parse(readFileSync(path.join(USERS_DIR, "users.graphql"), "utf8")),
        url: `http://${HOST_FROM_CONTAINER}:${proxy.port}/graphql`,
      },
      {
        name: "recipes",
        typeDefs: parse(readFileSync(path.join(RECIPES_DIR, "recipe.graphql"), "utf8")),
        url: `http://${HOST_FROM_CONTAINER}:${recipesPort}/graphql`,
      },
    ]);
    if (!composition.supergraphSdl) {
      throw new Error(`Supergraph composition failed: ${JSON.stringify(composition.errors)}`);
    }

    router = await new GenericContainer("ghcr.io/graphql-hive/router:latest")
      .withCopyContentToContainer([
        { content: composition.supergraphSdl, target: "/app/supergraph.graphql" },
        {
          content: "supergraph:\n  source: file\n  path: ./supergraph.graphql\n",
          target: "/app/router.config.yaml",
        },
      ])
      .withExposedPorts(4000)
      // The image has no shell, so the default in-container port check can't run.
      .withWaitStrategy(Wait.forLogMessage("supergraph loaded successfully"))
      .start();
    const routerUrl = `http://${router.getHost()}:${router.getMappedPort(4000)}/graphql`;
    await waitForGraphQL(routerUrl, 30_000);

    return {
      graphql: (query, variables) => postGraphQL(routerUrl, query, variables),
      usersSubgraphRequests: proxy.requests,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
};
