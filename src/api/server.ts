import { buildApp, port } from "./app.js";
import { closeConnection } from "./kuzu-client.js";

const app = await buildApp({ serveUi: true });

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
