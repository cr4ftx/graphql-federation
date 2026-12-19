import fs from "fs";
import path from "path";

import { printSubgraphSchema } from "@apollo/subgraph";
import { parse, print } from "graphql";
import { expect, it } from "vitest";

import { schema } from "../src/recipes/presentations/presentation/schema.js";

// Composition and the e2e harness read the committed SDL, not the code.
it("committed recipe.graphql matches the Pothos schema (run `pnpm print-schema`)", () => {
  const committed = fs.readFileSync(path.join(import.meta.dirname, "../recipe.graphql"), "utf8");

  // print(parse()) normalizes away oxfmt's formatting.
  expect(print(parse(committed))).toBe(print(parse(printSubgraphSchema(schema))));
});
