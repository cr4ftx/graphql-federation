import SchemaBuilder from "@pothos/core";
import DirectivesPlugin from "@pothos/plugin-directives";
import FederationPlugin from "@pothos/plugin-federation";
import { DateTimeISOResolver } from "graphql-scalars";

export const builder = new SchemaBuilder<{
  Scalars: {
    DateTimeISO: { Input: Date; Output: Date };
  };
}>({
  plugins: [DirectivesPlugin, FederationPlugin],
});

builder.addScalarType("DateTimeISO", DateTimeISOResolver);
