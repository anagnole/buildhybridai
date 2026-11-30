import type { IncomingMessage, ServerResponse } from "node:http";
import { buildApp } from "../src/api/app.js";

const ready = buildApp({ serveUi: false }).then(async (app) => {
  await app.ready();
  return app;
});

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await ready;
  app.server.emit("request", req, res);
}
