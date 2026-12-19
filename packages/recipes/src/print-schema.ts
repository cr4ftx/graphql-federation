import fs from "fs";
import path from "path";

import { printSubgraphSchema } from "@apollo/subgraph";

import { schema } from "./recipes/presentations/presentation/schema.js";

fs.writeFileSync(path.join(import.meta.dirname, "../recipe.graphql"), printSubgraphSchema(schema));
