# Load tests

Find the capacity of the federation under a mixed workload, with no artificial latency and a
realistic data volume, and name the bottleneck at each configuration.

## Setup

- No artificial latency: query time is the real cost of the query.
- Index on `recipe (user_id, created_at, id)`: per-user pages are index scans (~0.07 ms for a
  first page) instead of full table scans.
- Pagination at both levels: `users` and `User.recipes` are Relay connections (#8, #9). Pages
  of 20 recipes, so a `users(first: 100)` response carries 2,000 recipes.
- Data volume: 100,000 users with 50–100 recipes each (7.5M recipes, 2.9 GB with indexes), well
  past Postgres's `shared_buffers`, so cache misses are part of the measurement.
- Mixed workload: three weighted scenarios (below).

## Workload

`src/simulation.gatling.ts` splits the total arrival rate across three scenarios by `mix`:

| Scenario           | Share | Requests                                                                  |
| ------------------ | ----- | ------------------------------------------------------------------------- |
| User profile       | 60 %  | `user(id)` + `recipes(first: 20)`, id drawn at random from 100k users     |
| Browse recipes     | 30 %  | `recipes(first: 20)`, then page 2 with the saved cursor, each with `user` |
| Users with recipes | 10 %  | `users(first: 100) { recipes(first: 20) }`                                |

The mix is a placeholder, not measured traffic. "Users with recipes" always reads the same
first 100 users, so its rows stay cached, unlike the random ids of "User profile".

What each scenario costs the subgraphs:

- **User profile**: `users` looks up one user by id; `recipes` resolves one `_entities` user,
  one index scan.
- **Browse recipes**, per page: `recipes` reads a keyset page of `Query.recipes`; the router
  resolves 20 `Recipe.user` references through one `_entities` call to `users`.
- **Users with recipes**: `users` reads one keyset page of 100; `recipes` resolves 100 users,
  either 100 index scans in 100 queries (no dataloader) or one `LATERAL` query doing the same
  100 index scans, 20 rows each (dataloader).

## Definition of the limit

A step is **sustained** when, for the whole step and for **every** scenario:

- error rate < 1 % (non-200, `errors` in the body, or timeouts),
- throughput keeps up with the arrival rate, and p95 doesn't keep climbing through the step,
- p95 stays under the scenario's target. Starting targets, to revise once a baseline exists:

  | Request            | p95 target |
  | ------------------ | ---------- |
  | User with recipes  | 200 ms     |
  | Recipes page 1 / 2 | 200 ms     |
  | Users with recipes | 1 s        |

**Capacity** = the highest total arrival rate that's still sustained. Report p50/p95/p99 per
request at that step, and which scenario failed first.

## Test bench

Keep it identical across runs:

- [ ] Recipes DB migrated (`pnpm migrate up` in `packages/recipes`) and both databases seeded
      (`pnpm seed` in each package; the recipes seed takes ~2 min). Then `ANALYZE recipe`.
- [ ] Postgres without `log_statement=all`. Default `max_connections` (100) is enough for pools
      of 1 and 10.
- [ ] Subgraphs on the host in production mode (`users`: build and `node dist/main.js`;
      `recipes`: `node`/`tsx` without `pino-pretty`), rebuilt after the latest code changes.
- [ ] `users` pool fixed at `DB_POOL_MAX=10` for every run; only the `recipes` pool varies.
- [ ] Router: dedupe off, subgraph and router timeouts 10 s; the simulation waits 15 s.
- [ ] Warm-up: a minute at low rate before each run (JIT, query-plan cache, Postgres buffers).
- [ ] Record CPU and memory of `users`, `recipes`, the router and Postgres during each run
      (`pidstat -u -r -p <pid> 1`, `docker stats`), so the bottleneck can be named.
- [ ] Note what else runs on the machine: Gatling shares the CPU with everything under test.

Knobs:

```bash
DB_POOL_MAX=<n> DATA_LOADER=<true|false> node ...   # recipes subgraph
pnpm test:load startRate=<r> rateStep=<s> steps=<n> stepSeconds=<sec>
```

`startRate`/`rateStep` are the **total** rate; each scenario gets its `mix` share.

## Runs

Each configuration goes through three passes.

### 1. Cost per request

At a low constant rate, measure the CPU each process spends per request, so the ceiling can be
estimated rather than guessed:

```bash
pnpm test:load startRate=2 rateStep=1 steps=1 stepSeconds=60   # one level: 2 req/s
```

`CPU-seconds of a process during the run / requests completed` gives its cost per request (for
this mix). One saturated core caps that process at roughly `1 / cost` req/s; the most expensive
process is the likely bottleneck.

### 2. Coarse ramp

Find the range where it stops keeping up. Size the ramp from pass 1: start well below the
estimated ceiling and end at about twice it, e.g. for an estimate of ~100 req/s:

```bash
pnpm test:load startRate=10 rateStep=20 steps=10 stepSeconds=15
```

### 3. Fine stairs

Four steps at 0.75×, 1×, 1.25× and 1.5× the rough limit from pass 2, 30 s each, to get the
capacity and its percentiles.

### Matrix

| #   | DATA_LOADER | recipes pool |
| --- | ----------- | ------------ |
| A   | false       | 1            |
| B   | false       | 10           |
| C   | true        | 1            |
| D   | true        | 10           |

Questions the matrix should answer:

- Does the dataloader matter, and by how much? It turns 100 queries and 100 round trips into
  one.
- Does pool size still matter once queries take milliseconds, or does CPU take over at pool 1?
- Which process saturates first: `recipes` (serialising recipes), the router (merging), `users`
  (resolving `Recipe.user` references), or Postgres?

### Confirm the winner

Re-run the best configuration at ~80 % of its capacity for 5 minutes (`steps=1
stepSeconds=300`): latency and memory should stay flat.

## Results

Run 2026-12-20 as quick ramps instead of the three passes: 60 s per simulation, six 10 s steps,
50 → 350 req/s total (`startRate=50 rateStep=60 steps=6 stepSeconds=10`), then 100 → 700 for B
and D, which hadn't broken at 350. No warm-up run; the first steps serve as one. Capacity is the
last sustained step; "ceiling" is the throughput the system levelled off at once overloaded.

| #   | DATA_LOADER | Pool | Capacity (req/s)       | First to fail       | Bottleneck                                   | Report                                                             |
| --- | ----------- | ---- | ---------------------- | ------------------- | -------------------------------------------- | ------------------------------------------------------------------ |
| A   | false       | 1    | 170 (ceiling ~210)     | all at once, at 230 | the one recipes connection (~11 queries/req) | `jssimulation-20261220160329036`                                   |
| B   | false       | 10   | 350 (ceiling ~355)     | all at once, at 460 | recipes CPU (one core, ~100 %)               | `jssimulation-20261220160955682`, `jssimulation-20261220161333097` |
| C   | true        | 1    | 290 (ceiling ~340)     | all at once, at 350 | the one recipes connection (batch query)     | `jssimulation-20261220161104289`                                   |
| D   | true        | 10   | 350–390 (ceiling ~390) | all at once, at 460 | recipes CPU (one core, ~100 %)               | `jssimulation-20261220161213179`, `jssimulation-20261220161501904` |
| C'  | true        | 1    | 350 (ceiling ~370)     | all at once, at 460 | recipes CPU (one core, ~100 %)               | `jssimulation-20261220173642395`, `jssimulation-20261220173904181` |
| D'  | true        | 10   | 350 (ceiling ~400)     | all at once, at 460 | recipes CPU (one core, ~100 %)               | `jssimulation-20261220173750883`, `jssimulation-20261220174030308` |

A–D ran the dataloader's batch as a `ROW_NUMBER()` window over every recipe of the batch's users
(~7,500 rows, 12.7 ms, parallel workers) to keep 20 each. C' and D' rerun C and D after switching
it to a `LATERAL` join on the index (2,000 rows, 0.85 ms).

No errors up to capacity in any run. The only errors were C's high ramp past its ceiling: 1,520
requests hit Gatling's 15 s timeout while queued. Past capacity every scenario degrades together:
they queue on the same saturated resource. At the B and D ceilings the router sat at 67–74 % of a
core, `users` at 33–36 %, Postgres at 94–130 % of the machine's 24 cores.

Percentiles at capacity, per request. Read from the report's per-second series over the step:
p50 and p95 are the median of the per-second values, p99 the worst second.

| #   | Step | Request            | p50   | p95    | p99    | Errors |
| --- | ---- | ------------------ | ----- | ------ | ------ | ------ |
| A   | 170  | User with recipes  | 16 ms | 45 ms  | 68 ms  | 0      |
| A   | 170  | Recipes page 1     | 11 ms | 51 ms  | 79 ms  | 0      |
| A   | 170  | Recipes page 2     | 6 ms  | 46 ms  | 87 ms  | 0      |
| A   | 170  | Users with recipes | 63 ms | 105 ms | 116 ms | 0      |
| B   | 350  | User with recipes  | 24 ms | 44 ms  | 77 ms  | 0      |
| B   | 350  | Recipes page 1     | 25 ms | 47 ms  | 117 ms | 0      |
| B   | 350  | Recipes page 2     | 25 ms | 51 ms  | 115 ms | 0      |
| B   | 350  | Users with recipes | 57 ms | 100 ms | 118 ms | 0      |
| C   | 290  | User with recipes  | 12 ms | 28 ms  | 38 ms  | 0      |
| C   | 290  | Recipes page 1     | 11 ms | 33 ms  | 74 ms  | 0      |
| C   | 290  | Recipes page 2     | 7 ms  | 46 ms  | 76 ms  | 0      |
| C   | 290  | Users with recipes | 43 ms | 94 ms  | 111 ms | 0      |
| D   | 350  | User with recipes  | 9 ms  | 22 ms  | 42 ms  | 0      |
| D   | 350  | Recipes page 1     | 11 ms | 32 ms  | 64 ms  | 0      |
| D   | 350  | Recipes page 2     | 6 ms  | 32 ms  | 63 ms  | 0      |
| D   | 350  | Users with recipes | 44 ms | 95 ms  | 115 ms | 0      |
| C'  | 350  | User with recipes  | 14 ms | 29 ms  | 44 ms  | 0      |
| C'  | 350  | Recipes page 1     | 14 ms | 38 ms  | 75 ms  | 0      |
| C'  | 350  | Recipes page 2     | 19 ms | 35 ms  | 70 ms  | 0      |
| C'  | 350  | Users with recipes | 43 ms | 89 ms  | 106 ms | 0      |
| D'  | 350  | User with recipes  | 8 ms  | 21 ms  | 41 ms  | 0      |
| D'  | 350  | Recipes page 1     | 11 ms | 26 ms  | 65 ms  | 0      |
| D'  | 350  | Recipes page 2     | 7 ms  | 27 ms  | 64 ms  | 0      |
| D'  | 350  | Users with recipes | 40 ms | 88 ms  | 107 ms | 0      |

Findings:

- **Pool size matters most at pool 1**: one connection serialises every query. Without the
  dataloader the mix averages ~11 queries per request (100 for "Users with recipes"), so A
  caps at ~210 req/s ≈ 2,300 queries/s, ~0.4 ms per round trip. Pool 10 lifts it to ~355.
- **The dataloader helps on one connection** (C' ~370 vs A ~210) and a little at pool 10 (D'
  ~400 vs B ~355, with lower latency throughout).
- **`LATERAL` over `ROW_NUMBER()`** for the batch: Postgres CPU over the 50 → 350 ramp fell from
  ~70 % to ~42 %, and one connection is no longer a limit (C' ~370 vs C ~340, now bound by
  `recipes` CPU like D'). Pool 10 barely moves (D' ~400 vs D ~390): CPU was already the limit.
- **With pool 10 the `recipes` process saturates its single core** (Node's event loop). Nothing
  else is near its limit, so the next step up is more `recipes` processes, not a bigger pool.
- All p95s stayed far below target up to capacity; past it, latency jumps to seconds within one
  step, so the targets don't change any capacity figure.

## Scaling out

Run 2026-12-20 through `src/cluster.ts`: `recipes` with `WORKERS` = 1, 2, 4 and `DB_POOL_MAX=10`
per worker; `users` with 2 workers, pool 10 each. Dataloader configs use the `LATERAL` batch.
Ramp 100 → 1,300 req/s total in steps of 200 (`startRate=100 rateStep=200 steps=6
stepSeconds=10`), 60 s each.

| #   | DATA_LOADER | recipes workers | Sustained (req/s) | Ceiling (req/s) | Report                           |
| --- | ----------- | --------------- | ----------------- | --------------- | -------------------------------- |
| B1  | false       | 1               | 300               | ~330            | `jssimulation-20261220184636847` |
| D1  | true        | 1               | 300               | ~380            | `jssimulation-20261220184845155` |
| B2  | false       | 2               | 500               | ~500            | `jssimulation-20261220185010867` |
| D2  | true        | 2               | 500               | ~500            | `jssimulation-20261220185134739` |
| B4  | false       | 4               | 500               | ~500            | `jssimulation-20261220185258200` |
| D4  | true        | 4               | 500               | ~500            | `jssimulation-20261220185421197` |

p95 at the sustained step, "User with recipes" / "Users with recipes": B1 35 / 105 ms, D1 21 / 91,
B2 50 / 105, D2 36 / 107, B4 29 / 103, D4 27 / 89. No errors up to the sustained step.

Findings:

- **A second worker lifts the ceiling from ~330–380 to ~500 req/s; a fourth adds nothing**, with
  or without the dataloader. With one worker `recipes` is the limit, as before.
- **At ~500 req/s nothing measured is saturated.** A constant 600 req/s on D4 (report
  `jssimulation-20261220185604863`) ran fine for ~20 s, then latency jumped to 2–3 s while the
  machine was 56 % idle: `recipes` workers at 67–76 % of a core each, `users` workers under
  50 %, the router ~110 %, Postgres ~120 %. Kernel time was high (14 % system, 6 % softirq), so
  the suspects are the network path rather than CPU: the router container reaches the
  subgraphs through Docker Desktop's `host.docker.internal` forwarding, or a connection limit
  in the router or the pools. Not identified yet.
- **The dataloader makes no difference at the ~500 ceiling**, because that ceiling isn't in
  `recipes` or Postgres. Below it, D keeps lower latency than B at every worker count.
- **Past capacity, throughput collapses.** Once queued requests wait more than 10 s, the
  router's subgraph timeout (`SUBGRAPH_REQUEST_TIMEOUT`) fails them after `recipes` has already
  done the work, and successful responses drop towards zero instead of holding at the ceiling.

## Later

- **Stress test**: ramp the winning configuration well past capacity (e.g.
  `rampUsersPerSec(1).to(<3× capacity>).during(600)`, `maxDuration(900)`) with a 5–10 s request
  timeout, to see how it fails (timeouts, OOM, crash) and whether it recovers when the load
  drops.
- Replace the placeholder mix with measured traffic if there ever is any.
- Compare the Apollo router (commented out in `docker-compose.yml`) against Hive on the winning
  configuration.
