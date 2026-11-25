import { fileURLToPath } from "node:url";
import path from "node:path";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { graphRoutes } from "./routes/graph.js";
import { templateRoutes } from "./routes/templates.js";
import { documentRoutes } from "./routes/documents.js";
import { toolRoutes } from "./routes/tools.js";
import { closeConnection } from "./kuzu-client.js";

const app = Fastify({ logger: true });

// ─── Who may call the API ──────────────────────────────────────────────────
// The API returns identifiable patient data, so only this app may use it:
// - Host must be this machine (or one listed in ALLOWED_HOSTS). This blocks
//   DNS rebinding, where another site's domain is pointed at 127.0.0.1.
// - Requests from another page carry its Origin; only this app's own origin
//   (and the Vite dev server's) is accepted, port included, so other local
//   dev servers are refused too. No CORS headers are sent either.
const port = parseInt(process.env.UI_PORT ?? "4400", 10);
const devUiPort = parseInt(process.env.DEV_UI_PORT ?? "4401", 10);
const allowedHostnames = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  ...(process.env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
]);

const allowedOrigins = new Set([
  ...[...allowedHostnames].flatMap((h) => [`http://${h}:${port}`, `http://${h}:${devUiPort}`]),
  ...(process.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim().toLowerCase()).filter(Boolean),
]);

function hostnameOf(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

app.addHook("onRequest", async (req, reply) => {
  if (!req.url.startsWith("/api/")) return;
  const host = hostnameOf(req.headers.host);
  if (!host || !allowedHostnames.has(host)) {
    return reply.status(403).send({ error: "Host not allowed" });
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !allowedOrigins.has(origin.toLowerCase())) {
    return reply.status(403).send({ error: "Origin not allowed" });
  }
});

// Serve built React app
const distDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../dist/ui",
);
await app.register(fastifyStatic, {
  root: distDir,
  prefix: "/",
  wildcard: false,
});

// SPA fallback
app.setNotFoundHandler(async (req, reply) => {
  if (req.url.startsWith("/api/")) {
    return reply.status(404).send({ error: "Not found" });
  }
  return reply.sendFile("index.html");
});

// Routes
await app.register(toolRoutes, { prefix: "/api" });
await app.register(graphRoutes, { prefix: "/api" });
await app.register(templateRoutes, { prefix: "/api" });
await app.register(documentRoutes, { prefix: "/api" });

// Graceful shutdown
async function shutdown() {
  console.log("[ehr-ui] Shutting down...");
  await closeConnection();
  await app.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// This server holds identifiable patient data, so it only listens on this
// machine unless EHR_HOST is set (e.g. EHR_HOST=0.0.0.0 inside a container).
// Not plain HOST: some shells and CI systems already set that to the hostname.
const host = process.env.EHR_HOST ?? "127.0.0.1";
await app.listen({ port, host });
console.log(`[ehr-ui] server listening on http://localhost:${port}`);
