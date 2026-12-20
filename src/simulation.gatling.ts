import {
  csv,
  getParameter,
  incrementUsersPerSec,
  jsonPath,
  StringBody,
  scenario,
  simulation,
} from "@gatling.io/core";
import { http, status } from "@gatling.io/http";

// Open-model capacity test: the total arrival rate climbs in stairs, split across the scenarios
// by `mix`, so each level's latency and error rate can be read off the report, e.g.
// `pnpm test:load startRate=1 rateStep=1 steps=10`.
export default simulation((setUp) => {
  const startRate = Number(getParameter("startRate", "1"));
  const rateStep = Number(getParameter("rateStep", "1"));
  const steps = Number(getParameter("steps", "10"));
  const stepSeconds = Number(getParameter("stepSeconds", "20"));

  const httpProtocol = http
    .baseUrl("http://127.0.0.1:4000")
    .acceptHeader("application/json")
    .contentTypeHeader("application/json");

  // `#{...}` in variables is Gatling EL, filled from the feeder or the session per request.
  const graphql = (name: string, query: string, variables: Record<string, unknown> = {}) =>
    http(name)
      .post("/graphql")
      .body(StringBody(JSON.stringify({ query, variables })))
      // Above the router's 10 s timeout, so a router-side timeout shows up as an error.
      .requestTimeout(15)
      // The router answers 200 with `errors` when a subgraph call fails.
      .check(status().is(200), jsonPath("$.errors").notExists());

  // The seeded users' ids: `md5('user-' || n)::uuid` for n in 1..100000 (packages/users/seed.sql).
  const userIds = csv("user-ids.csv").random();

  const userProfile = scenario("User profile")
    .feed(userIds)
    .exec(
      graphql(
        "User with recipes",
        `query User($id: String!) {
          user(id: $id) {
            id
            firstName
            lastName
            recipes(first: 20) {
              edges {
                node {
                  id
                  ingredients
                  title
                }
              }
            }
          }
        }`,
        { id: "#{userId}" },
      ),
    );

  const recipesQuery = `query Recipes($after: String) {
    recipes(first: 20, after: $after) {
      edges {
        node {
          id
          title
          user {
            id
            firstName
          }
        }
      }
      pageInfo {
        endCursor
      }
    }
  }`;

  const browseRecipes = scenario("Browse recipes").exec(
    graphql("Recipes page 1", recipesQuery).check(
      jsonPath("$.data.recipes.pageInfo.endCursor").saveAs("endCursor"),
    ),
    graphql("Recipes page 2", recipesQuery, { after: "#{endCursor}" }),
  );

  const usersWithRecipes = scenario("Users with recipes").exec(
    graphql(
      "Users with recipes",
      `query Users {
        users(first: 100) {
          edges {
            node {
              id
              firstName
              lastName
              recipes(first: 20) {
                edges {
                  node {
                    id
                    ingredients
                    title
                  }
                }
              }
            }
          }
        }
      }`,
    ),
  );

  // Share of the total arrival rate per scenario. Placeholder mix, not measured traffic: replace
  // it with production's operation mix once there is one.
  const mix = [
    { scn: userProfile, weight: 0.6 },
    { scn: browseRecipes, weight: 0.3 },
    { scn: usersWithRecipes, weight: 0.1 },
  ];

  setUp(
    ...mix.map(({ scn, weight }) =>
      scn.injectOpen(
        incrementUsersPerSec(rateStep * weight)
          .times(steps)
          .eachLevelLasting(stepSeconds)
          .startingFrom(startRate * weight),
      ),
    ),
  ).protocols(httpProtocol);
});
