import { builder } from "./builder.js";
import "./recipe.schema.js";

export const schema = builder.toSubGraphSchema({
  linkUrl: "https://specs.apollo.dev/federation/v2.6",
});
