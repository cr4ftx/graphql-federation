import { type ChildProcess, execFileSync, spawn } from "child_process";
import { createServer } from "net";
import path from "path";

import { afterAll, beforeAll, expect, it } from "vitest";

const PACKAGE_DIR = path.resolve(__dirname, "..");

let primary: ChildProcess;
let port: number;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

const workerPids = () => {
  try {
    // Match on the command line: on a transform-cache miss, tsx gives the primary an esbuild child too.
    return execFileSync("pgrep", ["-P", String(primary.pid), "-f", "cluster\\.[jt]s$"], {
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .map(Number);
  } catch {
    // pgrep exits 1 when nothing matches.
    return [];
  }
};

const waitFor = async (check: () => boolean | Promise<boolean>, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`condition not met in ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const typename = async () => {
  const response = await fetch(`http://localhost:${port}/graphql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "{ __typename }" }),
  });
  return response.json();
};

beforeAll(async () => {
  port = await freePort();
  execFileSync("pnpm", ["build"], { cwd: PACKAGE_DIR, stdio: "ignore" });
  // The same command as `pnpm start` runs after building, spawned directly so primary.pid is the cluster primary.
  primary = spawn("node", ["dist/cluster.js"], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, PORT: String(port), WORKERS: "2" },
    // stderr inherited so a worker that fails to boot says why instead of timing out silently.
    stdio: ["ignore", "ignore", "inherit"],
    detached: true,
  });
  await waitFor(
    () =>
      typename().then(
        () => true,
        () => false,
      ),
    30_000,
  );
}, 90_000);

afterAll(() => {
  // Kill the whole group: a worker outliving the primary hits EPIPE writing to the dead IPC channel.
  if (primary?.pid) process.kill(-primary.pid);
});

it("serves GraphQL on PORT from WORKERS worker processes, without replacing one that dies", async () => {
  expect(await typename()).toEqual({ data: { __typename: "Query" } });
  expect(workerPids()).toHaveLength(2);

  const [victim, survivor] = workerPids();
  process.kill(victim!);
  await waitFor(() => !workerPids().includes(victim!));
  // A re-fork would be immediate; give it time to show up if it were there.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(workerPids()).toEqual([survivor]);

  expect(await typename()).toEqual({ data: { __typename: "Query" } });
});
