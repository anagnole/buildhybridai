# EHR Clinical Assistant

A doctor-facing clinical assistant: a chat that answers questions over a synthetic EHR knowledge graph, paired with an interactive Sigma.js graph view that expands as the assistant calls tools.

**Hybrid AI with a privacy boundary.** Cloud Gemini does the reasoning and tool calling, but it never sees who a patient is. Identifiers are removed on the doctor's device before anything is sent, using [Firebase AI Logic](https://firebase.google.com/docs/ai-logic) hybrid inference:

| Step | Where | How |
|---|---|---|
| Remove identifiers from the doctor's question | On device | **Gemini Nano** (`ONLY_ON_DEVICE`) reads the question and lists names, places, contacts, IDs and dates, including ones no rule could know (relatives, misspellings, towns). Local rules then check the same text as a safety net (patient directory, UUIDs, contacts, ISO dates) |
| Plan the answer, call tools | Cloud | **Gemini** (`ONLY_IN_CLOUD`) with function calling over 18 clinical tools |
| Run the tools | Hospital-side server | Fastify + embedded [Kuzu](https://kuzudb.com/) graph database |
| De-identify every tool result | On device | Names, IDs, providers and facilities become placeholders (`PATIENT_1`, `CLINICIAN_1`); addresses are dropped; dates are shifted by a hidden per-conversation offset; ages 90+ are capped |
| Put real values back | On device | The doctor reads real names and dates; generated documents are filled in locally before saving |

Every answer has a **"What left this device"** panel showing what Gemini Nano found in the question, and the exact question and tool results the cloud received.

If Gemini Nano isn't available, the rules still run, and the doctor is shown exactly what would be sent and asked to confirm before anything leaves the device. The SDK's `ONLY_ON_DEVICE` mode alone isn't enough here: in a browser with no on-device model API it sends the request to the cloud, so the app checks availability itself before every on-device call (`src/ui/lib/privacy/on-device.ts`).

A ready-to-run **200-patient graph ships in the repo** (`data/ehr-tier200.kuzu`), so the app works on a fresh clone with no data pipeline.

[![Demo](docs/demo-screenshot.png)](https://youtu.be/X7BhfGabk70)
> **[Watch the demo](https://youtu.be/X7BhfGabk70)** (earlier version, before the hybrid privacy layer).

## Quick start

```bash
npm install
npm run ui            # build + serve on http://localhost:4400
# or:
npm run ui:dev        # hot-reload dev server (Vite + API)
```

Open http://localhost:4400.

If the server fails with `Cannot find module` for Kuzu, your npm blocked Kuzu's install script, which fetches its native binary. Run `npm install-scripts approve kuzu` and then `npm install` again.

### Firebase setup

1. Create a Firebase project, open **AI Logic**, and enable the **Gemini Developer API**.
2. Add a **Web app** and copy its config into `.env` (see `.env.example`).
3. Optional for development, required for production: set up **App Check** with reCAPTCHA Enterprise and add the site key to `.env`.
4. If App Check enforcement is on, each developer machine needs a debug token: leave `VITE_APPCHECK_DEBUG_TOKEN` empty, run `npm run ui:dev`, open the app, copy the token printed in the browser console, add it under **App Check > Apps > Manage debug tokens**, and put it in `.env`. Keep it private: anyone with it can call the project's Gemini quota.

Without `.env` the chat shows setup instructions; the graph panel still works.

On the free tier the Gemini Developer API allows only about 20 requests per model per day, and one question can take 5–8 requests (one per round of tool calls). Set `VITE_GEMINI_MODEL` to another model to use its separate quota, or turn on billing for the project.

### On-device model (Gemini Nano in Chrome)

Chrome downloads Gemini Nano on first use (roughly 20 GB of free disk space is needed). The badge in the chat header shows its state; click **Enable on-device AI** to start the download. Until it finishes, identifiers are removed by local rules only.

- The download goes through Chrome's temp folder. If it stops with "Update error", that disk is probably full: start Chrome with `TMPDIR` pointing at a drive with space, e.g. `TMPDIR=/path/with/space google-chrome`.
- The first check after Chrome starts, or after the model has been idle, takes about a minute while Nano loads. After that each question takes about 5–7 s on a laptop GPU.
- `chrome://on-device-internals` shows whether the device qualifies and the model's state.

The server holds identifiable data, so it listens on `127.0.0.1` only and its API only answers this app: requests from other websites (by `Origin`) or other host names (DNS rebinding) are refused. To deploy it elsewhere, set `EHR_HOST=0.0.0.0` and list the public host and origin in `ALLOWED_HOSTS` and `ALLOWED_ORIGINS` (comma-separated).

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
│   ├── api/               # Fastify API, Kuzu client, 18 EHR tools (no LLM here)
│   └── ui/                # React + Sigma.js frontend
│       └── lib/
│           ├── assistant/ # cloud Gemini loop + system prompt
│           └── privacy/   # pseudonymization, on-device redaction
└── .env.example           # Firebase config template
```

## Tech stack

TypeScript · Firebase AI Logic (Gemini Nano + Gemini) · Fastify · React 19 · Sigma.js / graphology · Kuzu (embedded graph DB)

The synthetic patients are generated with [Synthea](https://github.com/synthetichealth/synthea); this repo ships only the prebuilt graph, not the generator.
