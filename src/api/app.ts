import { fileURLToPath } from "node:url";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { graphRoutes } from "./routes/graph.js";
import { templateRoutes } from "./routes/templates.js";
import { documentRoutes } from "./routes/documents.js";
import { toolRoutes } from "./routes/tools.js";

export const port = parseInt(process.env.UI_PORT ?? "4400", 10);

export async function buildApp({ serveUi }: { serveUi: boolean }): Promise<FastifyInstance> {
  const app = Fastify({ logger: true });

  // ─── Who may call the API ──────────────────────────────────────────────────
  // The API returns identifiable patient data, so only this app may use it:
  // - Host must be this machine (or one listed in ALLOWED_HOSTS). This blocks
  //   DNS rebinding, where another site's domain is pointed at 127.0.0.1.
  // - Requests from another page carry its Origin; only this app's own origin
  //   (and the Vite dev server's) is accepted, port included, so other local
  //   dev servers are refused too. No CORS headers are sent either.
  const devUiPort = parseInt(process.env.DEV_UI_PORT ?? "4401", 10);
  const vercelHosts = [
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ]
    .filter((h): h is string => Boolean(h))
    .map((h) => h.toLowerCase());
  const allowedHostnames = new Set([
    "localhost",
    "127.0.0.1",
    "[::1]",
    ...vercelHosts,
    ...(process.env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
  ]);

  const allowedOrigins = new Set([
    ...[...allowedHostnames].flatMap((h) => [`http://${h}:${port}`, `http://${h}:${devUiPort}`]),
    ...vercelHosts.map((h) => `https://${h}`),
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

  if (serveUi) {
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
  }

  // Routes
  await app.register(toolRoutes, { prefix: "/api" });
  await app.register(graphRoutes, { prefix: "/api" });
  await app.register(templateRoutes, { prefix: "/api" });
  await app.register(documentRoutes, { prefix: "/api" });

  return app;
}
