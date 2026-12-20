import SchemaBuilder from "@pothos/core";
import DirectivesPlugin from "@pothos/plugin-directives";
import FederationPlugin from "@pothos/plugin-federation";
import RelayPlugin from "@pothos/plugin-relay";
import { DateTimeISOResolver } from "graphql-scalars";

export const builder = new SchemaBuilder<{
  DefaultFieldNullability: false;
  Scalars: {
    DateTimeISO: { Input: Date; Output: Date };
  };
}>({
  plugins: [DirectivesPlugin, RelayPlugin, FederationPlugin],
  // The users subgraph defines PageInfo too.
  relay: { pageInfoTypeOptions: { shareable: true } },
  defaultFieldNullability: false,
});

builder.addScalarType("DateTimeISO", DateTimeISOResolver);
