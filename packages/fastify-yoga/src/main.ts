import { buildApp } from "./app.js";

buildApp().listen({ port: Number(process.env.PORT ?? 3001) });
