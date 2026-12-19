import fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { createYoga } from "graphql-yoga";

import { runWithDataLoaderContext } from "./recipes/presentations/presentation/dataloader.context.js";
import { schema } from "./recipes/presentations/presentation/schema.js";
import { pool } from "./recipes/presentations/repository/database.js";

export const buildApp = () => {
  const app = fastify({ logger: true });

  const yoga = createYoga<{
    req: FastifyRequest;
    reply: FastifyReply;
  }>({
    schema,
    logging: {
      debug: (...args) => args.forEach((arg) => app.log.debug(arg)),
      info: (...args) => args.forEach((arg) => app.log.info(arg)),
      warn: (...args) => args.forEach((arg) => app.log.warn(arg)),
      error: (...args) => args.forEach((arg) => app.log.error(arg)),
    },
  });

  app.route({
    url: yoga.graphqlEndpoint,
    method: ["GET", "POST", "OPTIONS"],
    handler: (req, reply) =>
      runWithDataLoaderContext(() =>
        yoga.handleNodeRequestAndResponse(req, reply, {
          req,
          reply,
        }),
      ),
  });

  app.addHook("onClose", () => pool.end());

  return app;
};
