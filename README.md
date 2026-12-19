# GraphQL federation

Create an API gateway that federates at least 2 graphql services.
Docker compose to orchestrate.

## API gateway

Expose a federated gateway using apollo and hive, each of them propose a router and a gateway, try both.

## Services

- nestjs/apollo graphql app
- fastify/yoga graphql app

## Development

```bash
pnpm dev                 # compose the supergraph, start Postgres and the router
pnpm test:integration    # run both subgraphs' integration tests (needs Docker)
pnpm test:e2e            # query both subgraphs through the Hive router (needs Docker)

# in each app (packages/nestjs-app, packages/fastify-yoga)
pnpm migrate up          # apply migrations
pnpm seed                # load dev data
pnpm dev                 # start the subgraph
pnpm test                # integration tests (needs Docker)
```

Postgres hosts one database per subgraph: `users` (nestjs-app) and `recipes` (fastify-yoga).
Each app reads `DATABASE_URL` and defaults to its database on `localhost:5432`.
New migration: `pnpm migrate create <name> -j sql`.

## Features

- [x] internal field resolver
- [x] federation field resolver
- [x] internal reference field resolver
- [x] add some repositories using node-pg
- [ ] load test using gatling
- [ ] implement a dataloader while mesuring performance
- [ ] cursor based pagination

## Benchmarks

Benchmarks a federated query with and without a dataloader

## Notes

- Harder to expose federated types with federation, might not be doable with nestjs code first approch
- Schema first approch gives more control, help defining a contract and overall is better for federation
