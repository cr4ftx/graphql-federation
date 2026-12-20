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
  in the router or the pools. Identified in the next section: Docker's port forwarding.
- **The dataloader makes no difference at the ~500 ceiling**, because that ceiling isn't in
  `recipes` or Postgres. Below it, D keeps lower latency than B at every worker count.
- **Past capacity, throughput collapses.** Once queued requests wait more than 10 s, the
  router's subgraph timeout (`SUBGRAPH_REQUEST_TIMEOUT`) fails them after `recipes` has already
  done the work, and successful responses drop towards zero instead of holding at the ceiling.

## Users dataloader

Run 2026-12-20 after #11: `DATA_LOADER=true` on `users` batches the `User` references of one
`_entities` call into one `WHERE id = ANY($1::uuid[])` query. DATA_LOADER is read per subgraph:
B has neither dataloader, D only the recipes one, E both. `users` always runs 2 workers, pool 10
each; `recipes` pool 10 per worker. Each simulation is 60 s, six 10 s steps.

### The ~500 req/s ceiling

- **Not in `recipes`.** The recipes subgraph's share of the mix, sent straight to `:3001` as
  the router sends it (`_entities` for one or 100 users, `recipes` pages), held a 100 → 1,100
  req/s ramp on 4 workers with no errors and a flat p95 of ~17 ms (report
  `jssimulation-20261220193427937`). At 1,100 req/s the workers used ~330 % in total and
  Postgres ~70 % at most.
- **It was Docker's port forwarding.** In the earlier 600 req/s run on D4, 4,988 of the 8,006
  errors were Gatling failing to _open_ a connection to `127.0.0.1:4000`
  (`ConnectTimeoutException ... after 10000 ms`), not slow responses. Docker Desktop runs the
  containers in its own VM and forwards published ports to WSL; the router reached the
  subgraphs through `host.docker.internal` the same way.
- **Fix: host networking for the router.** `network_mode: host` in `docker-compose.yml` (needs
  Docker Desktop → Settings → Resources → Network → "Enable host networking") and subgraph URLs
  on `127.0.0.1` in `router.config.yaml`. The same constant 600 req/s on D4 then ran clean for
  60 s: 0 errors, p95 35–50 ms, "Users with recipes" ~104 ms (report
  `jssimulation-20261220194248783`). Postgres keeps its forwarded port: the direct test went
  through it at 1,100 req/s.

Everything below runs on the host-networked router, so it isn't comparable with the ceilings
above, which the network capped.

### Results

First the coarse ramp, 100 → 1,100 in steps of 200 (`startRate=100 rateStep=200 steps=6
stepSeconds=10`). Every config held 300 (1 worker) or 500 (2 workers) and failed the next step,
too coarse to separate D from E, so D and E got fine stairs of 30 req/s around the ceiling
(`startRate=280` or `500`, `rateStep=30`). E2 held the top step and was rerun from 620. Ceiling
= completed requests per second (scenario arrivals) once responses stopped keeping up.

| #   | recipes DL | users DL | recipes workers | Capacity (req/s) | Ceiling (req/s) | Reports                                                                                              |
| --- | ---------- | -------- | --------------- | ---------------- | --------------- | ---------------------------------------------------------------------------------------------------- |
| B1  | false      | false    | 1               | 300              | ~330            | `jssimulation-20261220194422013`                                                                     |
| B2  | false      | false    | 2               | 500              | ~530            | `jssimulation-20261220194610703`                                                                     |
| D1  | true       | false    | 1               | 400              | ~390            | `jssimulation-20261220194753281`, `jssimulation-20261220195434358`                                   |
| D2  | true       | false    | 2               | 590              | ~590            | `jssimulation-20261220194905567`, `jssimulation-20261220195657771`                                   |
| E1  | true       | true     | 1               | 400              | ~410            | `jssimulation-20261220195036807`, `jssimulation-20261220195545846`                                   |
| E2  | true       | true     | 2               | 650              | ~670            | `jssimulation-20261220195213553`, `jssimulation-20261220195809819`, `jssimulation-20261220195948934` |

B's capacity comes from the coarse ramp only, so it's a lower bound within 200 req/s. D1's
capacity sits slightly above its ceiling: at 400 it just kept up, at 430 it fell to ~390. No
errors at or below capacity in any run. Past it, every run collapsed as before, once queued
requests hit the router's 10 s timeout.

D vs E at the same load, both sustained. CPU is the step's mean, summed over each subgraph's
workers. Postgres and the router come from `docker stats`. Queries per request are
`pg_stat_database.xact_commit` over a whole run with no errors:

| Load                 | Config | users CPU | Postgres CPU | recipes CPU | router CPU | users queries/s | recipes queries/s |
| -------------------- | ------ | --------- | ------------ | ----------- | ---------- | --------------- | ----------------- |
| 370 req/s, 1 worker  | D1     | 45 %      | 88 %         | 103 %       | 81 %       | —               | —                 |
| 370 req/s, 1 worker  | E1     | 34 %      | 40 %         | 103 %       | 81 %       | —               | —                 |
| 590 req/s, 2 workers | D2     | 77 %      | 153 %        | 213 %       | 134 %      | 6,731 (run)     | 689 (run)         |
| 590 req/s, 2 workers | E2     | 60 %      | 63 %         | 214 %       | 131 %      | 704 (run)       | 716 (run)         |

Over those two whole runs (500 → 650 req/s, 44,850 requests each): `users` ran 9.7 queries per
request without its dataloader and 0.98 with it. `recipes` ran ~1.0 in both. That matches the
mix: each Browse page sends 20 `Recipe.user` references, 20 queries unbatched, one batched.

"Recipes page 1 / 2" latency at the same load (p50 / p95, median of the per-second values):

| Load                 | D                      | E                      |
| -------------------- | ---------------------- | ---------------------- |
| 370 req/s, 1 worker  | 15 / 44 ms, 19 / 47 ms | 14 / 31 ms, 19 / 36 ms |
| 400 req/s, 1 worker  | 42 / 61 ms, 42 / 75 ms | 15 / 38 ms, 19 / 46 ms |
| 590 req/s, 2 workers | 29 / 66 ms, 30 / 66 ms | 9 / 45 ms, 6 / 46 ms   |

Percentiles at capacity, per request (p50 and p95 the median of the per-second values, p99 the
worst second):

| #   | Step | Request            | p50   | p95    | p99    | Errors |
| --- | ---- | ------------------ | ----- | ------ | ------ | ------ |
| D1  | 400  | User with recipes  | 39 ms | 56 ms  | 109 ms | 0      |
| D1  | 400  | Recipes page 1     | 42 ms | 61 ms  | 137 ms | 0      |
| D1  | 400  | Recipes page 2     | 42 ms | 75 ms  | 140 ms | 0      |
| D1  | 400  | Users with recipes | 73 ms | 105 ms | 150 ms | 0      |
| E1  | 400  | User with recipes  | 14 ms | 27 ms  | 160 ms | 0      |
| E1  | 400  | Recipes page 1     | 15 ms | 38 ms  | 164 ms | 0      |
| E1  | 400  | Recipes page 2     | 19 ms | 46 ms  | 94 ms  | 0      |
| E1  | 400  | Users with recipes | 50 ms | 90 ms  | 184 ms | 0      |
| D2  | 590  | User with recipes  | 26 ms | 56 ms  | 96 ms  | 0      |
| D2  | 590  | Recipes page 1     | 29 ms | 66 ms  | 103 ms | 0      |
| D2  | 590  | Recipes page 2     | 30 ms | 66 ms  | 126 ms | 0      |
| D2  | 590  | Users with recipes | 66 ms | 111 ms | 159 ms | 0      |
| E2  | 650  | User with recipes  | 18 ms | 48 ms  | 102 ms | 0      |
| E2  | 650  | Recipes page 1     | 21 ms | 58 ms  | 102 ms | 0      |
| E2  | 650  | Recipes page 2     | 23 ms | 54 ms  | 109 ms | 0      |
| E2  | 650  | Users with recipes | 61 ms | 105 ms | 145 ms | 0      |

Findings:

- **The users dataloader cuts `users` queries tenfold** (9.7 → 1.0 per request) and **Postgres
  CPU by more than half** (153 % → 63 % at 590 req/s). `users` CPU drops only ~20–25 %
  (77 % → 60 %): the per-query cost was a small part of its work.
- **Capacity: +10 % on 2 workers (D2 590 → E2 650), none on 1 worker (400 for both).** `recipes`
  is still the limit in every config. Its workers plateau at the same ~130 % each (event loop
  plus helper threads) in B2, D2 and E2. E2 gets more requests out of that plateau, probably
  because a less loaded Postgres and `users` leave more of the shared cores to `recipes`. Not
  measured directly.
- **"Recipes page 1/2" is faster with it, and the gap grows with load**: p50 30 → 6–9 ms and p95
  66 → 45 ms at 590 req/s. One batched lookup replaces 20 round trips per page.
- **The recipes dataloader still matters more on capacity**: B2 → D2 adds ~90 req/s (with ~10×
  fewer `recipes` queries), D2 → E2 another ~60.
- **The coarse ramp understated capacity**: a 200 req/s jump past the ceiling builds a queue
  that never drains, so the levelled-off throughput reads low (E2 ~620 on the coarse ramp,
  ~670 on fine stairs). Starting cold at the ceiling does the same: E2's rerun from 620 kept up
  but held p95 at ~400 ms from the backlog of its first seconds.

### 4 recipes workers

Same coarse ramp, then fine stairs 900 → 1,150 in steps of 50, with `mpstat` for the whole
machine (12 cores, 24 threads).

| #   | recipes DL | users DL | Capacity (req/s) | Ceiling (req/s) | Reports                                                            |
| --- | ---------- | -------- | ---------------- | --------------- | ------------------------------------------------------------------ |
| D4  | true       | false    | 900              | ~930            | `jssimulation-20261220200513289`, `jssimulation-20261220200809173` |
| E4  | true       | true     | 1,000            | ~990            | `jssimulation-20261220200625792`, `jssimulation-20261220200926672` |

D4's fine stairs started cold at 900 and carried a backlog throughout. Its capacity comes from
the coarse ramp, where it held 900 with p95 ~115 ms. E4 kept up through 1,000 and fell behind at
1,050. Its only errors (3 `SUBREQUEST_HTTP_ERROR` from `users`) came in the overloaded 1,100 step
of the coarse ramp.

At 900 req/s, both sustained (coarse ramp, step 4):

| Config | users CPU | Postgres CPU | recipes CPU | router CPU | users queries/s | Recipes page 1 / 2 (p50 / p95) |
| ------ | --------- | ------------ | ----------- | ---------- | --------------- | ------------------------------ |
| D4     | 144 %     | 264 %        | 440 %       | 207 %      | 10,785 (run)    | 53 / 116 ms, 52 / 118 ms       |
| E4     | 112 %     | 123 %        | 467 %       | 232 %      | 1,192 (run)     | 28 / 75 ms, 32 / 75 ms         |

Percentiles at capacity:

| #   | Step  | Request            | p50    | p95    | p99    | Errors |
| --- | ----- | ------------------ | ------ | ------ | ------ | ------ |
| D4  | 900   | User with recipes  | 47 ms  | 111 ms | 203 ms | 0      |
| D4  | 900   | Recipes page 1     | 53 ms  | 116 ms | 197 ms | 0      |
| D4  | 900   | Recipes page 2     | 52 ms  | 118 ms | 227 ms | 0      |
| D4  | 900   | Users with recipes | 114 ms | 184 ms | 268 ms | 0      |
| E4  | 1,000 | User with recipes  | 43 ms  | 100 ms | 169 ms | 0      |
| E4  | 1,000 | Recipes page 1     | 44 ms  | 108 ms | 171 ms | 0      |
| E4  | 1,000 | Recipes page 2     | 44 ms  | 105 ms | 165 ms | 0      |
| E4  | 1,000 | Users with recipes | 112 ms | 166 ms | 245 ms | 0      |

Findings:

- **4 workers scale, but less than linearly**: 400 → 650 → 1,000 req/s for E with 1, 2, 4
  workers (400, 325, 250 per worker). The users dataloader adds ~10 % at every count from 2 up
  (D4 900 → E4 1,000).
- **No single process saturates; the machine does.** At 950 req/s on E4 the machine was ~41 %
  idle. Every `recipes` worker ran at ~105–115 % (it levels off at ~130 %). 25 % of the
  machine was `nice` time: Docker Desktop's side (router ~215 %, Postgres ~115 %, and ~270 %
  that `docker stats` doesn't attribute, most likely the port forwarding between its VM and
  WSL). Core 0 took most of the network softirq (35 % against ~2.5 % elsewhere). With ~60 % of
  24 hardware threads busy, most of the 12 cores run two threads at once, so every process gets
  less per thread. That explains the falling per-worker figure. In the direct test, with nothing
  else running, 4 workers served 1,100 req/s at ~330 %.
- **Next**: more `recipes` workers would compete for the same cores. A higher figure needs
  Gatling on another machine, or Postgres and the router off Docker Desktop's forwarding.

## Later

- **Stress test**: ramp the winning configuration well past capacity (e.g.
  `rampUsersPerSec(1).to(<3× capacity>).during(600)`, `maxDuration(900)`) with a 5–10 s request
  timeout, to see how it fails (timeouts, OOM, crash) and whether it recovers when the load
  drops.
- Replace the placeholder mix with measured traffic if there ever is any.
- Compare the Apollo router (commented out in `docker-compose.yml`) against Hive on the winning
  configuration.
