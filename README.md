# EHR Clinical Assistant

A doctor-facing clinical assistant: a streaming chat that answers questions over a synthetic EHR knowledge graph, paired with an interactive Sigma.js graph view that expands as the assistant calls tools.

The assistant exposes 18 clinical tools (patient lookup, cohort queries, lab aggregation, temporal reasoning, document generation) and runs them against an embedded [Kuzu](https://kuzudb.com/) graph database. Claude models reach the tools over the Model Context Protocol; local open-weight models (via Ollama) call them natively.

A ready-to-run **200-patient graph ships in the repo** (`data/ehr-tier200.kuzu`), so the app works on a fresh clone with no data pipeline.

[![Demo](docs/demo-screenshot.png)](https://youtu.be/X7BhfGabk70)
> **[Watch the demo](https://youtu.be/X7BhfGabk70)** — Streaming chat with graph retrieval, document generation, and multi-model support.

## Quick start

```bash
npm install
npm run ui            # build + serve on http://localhost:4400
# or:
npm run ui:dev        # hot-reload dev server (Vite + API)
```

Open http://localhost:4400.

### Chat backends

- **Claude** — requires the [Claude CLI](https://docs.claude.com/en/docs/claude-code) installed and logged in. Tools are served by the self-contained local MCP server (`start-mcp-ehr.sh`).
- **Ollama (optional)** — run Ollama at `http://localhost:11434` to chat with local open-weight models. Only tool-capable models are listed.

The graph panel works without any LLM — use the search box to explore patients, conditions, medications, observations, and procedures.

## Using a different database

The app reads `KUZU_DB_PATH` (defaults to the bundled `data/ehr-tier200.kuzu`). Point it at any Kuzu graph built with the same schema:

```bash
KUZU_DB_PATH=/path/to/other.kuzu npm run ui
```

## Layout

```
├── data/
│   ├── ehr-tier200.kuzu   # bundled 200-patient graph (the app's default DB)
│   ├── templates/         # clinical document templates
│   └── documents/         # generated documents (runtime output)
├── src/
│   ├── api/               # Fastify API, Kuzu client, 18 EHR tools
│   ├── mcp-ehr/           # local MCP server wrapping the EHR tools
│   └── ui/                # React + Sigma.js frontend
└── start-mcp-ehr.sh       # MCP launcher (spawned by the chat backend)
```

## Tech stack

TypeScript · Fastify · React 19 · Sigma.js / graphology · Kuzu (embedded graph DB) · Model Context Protocol · `@anagnole/claude-cli-wrapper`

The synthetic patients are generated with [Synthea](https://github.com/synthetichealth/synthea); this repo ships only the prebuilt graph, not the generator.
