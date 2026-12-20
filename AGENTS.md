# AGENTS.md

A sandbox for Apollo Federation 2: two subgraphs behind a Hive router, each with its own Postgres database.

## Subgraphs

- **`packages/users`** (NestJS + Apollo): schema-first. `users.graphql` is the source of truth; resolvers implement it.
  - `DATA_LOADER=true` batches the `User` references of one `_entities` call into one query. The loader is keyed on the per-request GraphQL context; `resolveReference` needs `@Parent()` on the reference once another parameter has a decorator.
- **`packages/recipes`** (Fastify + Yoga): code-first with Pothos. The schema lives in `src/recipes/presentations/presentation/*.ts`. `recipe.graphql` is **generated**: change the Pothos code, then run `pnpm print-schema`. `test/schema.test.ts` goes red when the committed file drifts.
  - The builder sets `defaultFieldNullability: false`, so fields are non-null unless marked `nullable: true`. That keeps the SDL matching the old contract.
  - `DATA_LOADER=true` batches cursorless `User.recipes` pages (`first` or `last` alone) into one query per request; pages with `after`/`before` stay per-user, since a cursor belongs to one user. The unbatched path stays on purpose for benchmarking.

## Scaling

Each subgraph's `src/cluster.ts` (`pnpm start`) forks `WORKERS` processes (default: CPU count) that share its port through `node:cluster`, so the router keeps one URL per subgraph. A worker that dies stays dead, so a load test shows the crash instead of a silent respawn. recipes runs under `node --import tsx` with no build step: forked workers inherit the loader through `execArgv`. Each worker has its own `max: 1` pool, so Postgres connections scale with `WORKERS`.

## Composition

Composition is file-based: `pnpm compose` prints the recipes SDL, composes both SDL files into `supergraph.graphql`, and the router reads that file. Commit the regenerated `recipe.graphql` and `supergraph.graphql` with any schema change. Composed output is unformatted, so run `pnpm fmt` afterwards to keep the diff to real changes.

## Install

One `pnpm install` at the root installs every package (pnpm workspace, version pinned by `packageManager`). pnpm fails the install on a dependency's unreviewed build script: decide it in `allowBuilds` in `pnpm-workspace.yaml` (`true` to run it, `false` to skip).

`@pothos/plugin-federation` imports `@pothos/plugin-directives` without declaring it; the `packageExtensions` entry in `pnpm-workspace.yaml` patches that.

## Tests

All suites need Docker (Postgres via testcontainers), except each package's `cluster.integration.test.ts`, which only spawns the entry.

- **Integration** (`pnpm test:integration`, or `pnpm test` in a package): each subgraph over HTTP, including federation `_entities`. The users package's vitest only picks up `test/**/*.integration.test.ts`.
- **E2E** (`pnpm test:e2e`): starts both subgraphs and the Hive router, composing from the **committed** SDL files, so regenerate them before running.

The pre-commit hook runs `pnpm fmt` (oxfmt) on every commit; `pnpm lint` runs oxlint.
