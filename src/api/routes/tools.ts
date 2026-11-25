import type { FastifyPluginAsync } from "fastify";
import { TOOL_DEFS, executeTool, listClinicalVocabulary, listPatientDirectory } from "../tools.js";

const TOOL_NAMES = new Set(TOOL_DEFS.map((t) => t.function.name));

/**
 * Hospital-side data layer. The browser runs the assistant loop: cloud Gemini
 * decides which tool to call, the browser maps pseudonyms back to real IDs and
 * calls these endpoints, then de-identifies the result before it goes back to
 * the cloud. Nothing here talks to an LLM.
 */
export const toolRoutes: FastifyPluginAsync = async (app) => {
  app.get("/tools", async () => TOOL_DEFS.map((t) => t.function));

  app.post<{ Params: { name: string }; Body: { args?: unknown } }>(
    "/tools/:name",
    async (req, reply) => {
      const { name } = req.params;
      if (!TOOL_NAMES.has(name)) {
        return reply.status(404).send({ error: `Unknown tool: ${name}` });
      }
      const args = req.body?.args ?? {};
      if (typeof args !== "object" || args === null || Array.isArray(args)) {
        return reply.status(400).send({ error: "args must be an object" });
      }
      return { result: await executeTool(name, args as Record<string, unknown>) };
    },
  );

  // Names and IDs for local pseudonymization. Never sent to the cloud.
  app.get("/patients/directory", async () => listPatientDirectory());

  // Medical words, so the on-device filter doesn't mistake "diabetes" for a name.
  app.get("/clinical-vocabulary", async () => listClinicalVocabulary());
};
