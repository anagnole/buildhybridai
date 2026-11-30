# EHR Clinical Assistant

A doctor-facing clinical assistant: a chat that answers questions over a synthetic EHR knowledge graph, paired with an interactive Sigma.js graph view that expands as the assistant calls tools.

**Hybrid AI with a privacy boundary.** Cloud Gemini does the reasoning and tool calling, but it never sees who a patient is. Identifiers are removed on the doctor's device before anything is sent, using [Firebase AI Logic](https://firebase.google.com/docs/ai-logic) hybrid inference:

| Step | Where | How |
|---|---|---|
| Decide whether the question needs the cloud at all | On device | A rule checks that the question names exactly one patient in the record; then **Gemini Nano** decides whether one section of that patient's record answers it. If so, it is answered on the device and nothing is sent (see below) |
| Remove identifiers from the doctor's question | On device | **Gemini Nano** (`ONLY_ON_DEVICE`) reads the question and lists names, places, contacts, IDs and dates, including ones no rule could know (relatives, misspellings, towns). Local rules then check the same text as a safety net (patient directory, UUIDs, contacts, ISO dates) |
| Plan the answer, call tools | Cloud | **Gemini** (`ONLY_IN_CLOUD`) with function calling over 18 clinical tools |
| Run the tools | Hospital-side server | Fastify + embedded [Kuzu](https://kuzudb.com/) graph database |
| De-identify every tool result | On device | Names, IDs, providers and facilities become placeholders (`PATIENT_1`, `CLINICIAN_1`); addresses are dropped; dates are shifted by a hidden per-conversation offset; ages 90+ are capped |
| Put real values back | On device | The doctor reads real names and dates; generated documents are filled in locally before saving |

**Simple lookups never leave the device.** A doctor asking "Is Marilynn Lockman still on insulin?" doesn't need a cloud model. When a question names exactly one patient in the record (a rule: a model must never pick whose record is read), Gemini Nano gets the question with the name replaced by "the patient" and decides whether one section of the record answers it: medications, conditions, one lab test, vitals, age, or an overview. If it does, the app reads that section on the device and shows it; no request goes to the cloud, so these questions also work offline or when the cloud quota is used up. Anything needing judgment, comparisons, trends, several patients or a document goes to the cloud as usual. The answer is the record's data, not text Nano writes: in testing, Nano's written answers sometimes named drugs that weren't in the record. Each local answer says what Nano decided and has an **Ask cloud Gemini instead** button. Without Gemini Nano, every question goes to the cloud. See [Measuring the routing](#measuring-the-routing) for how well Nano decides.

Every cloud answer has a **"What left this device"** panel showing what Gemini Nano found in the question, and the exact question and tool results the cloud received.

If Gemini Nano isn't available, the rules still run, and the doctor is shown exactly what would be sent and asked to confirm before anything leaves the device. The SDK's `ONLY_ON_DEVICE` mode alone isn't enough here: in a browser with no on-device model API it sends the request to the cloud, so the app checks availability itself before every on-device call (`src/ui/lib/privacy/on-device.ts`).

A ready-to-run **200-patient graph ships in the repo** (`data/ehr-tier200.kuzu`), so the app works on a fresh clone with no data pipeline.

[![Demo: what the cloud received after Gemini Nano removed the identifiers](docs/demo-screenshot.jpg)](https://youtu.be/f2PSFCeJVgo)
> **[Watch the demo](https://youtu.be/f2PSFCeJVgo)** (2:52).

## Built for #BuildHybridAI

Built by Leonidas Anagnou and Christos Lasdas for the [#BuildHybridAI hackathon](https://firebasehybridaihackathon.devpost.com/).

**What existed before.** The app began as Leonidas's thesis project (June 2026): the Kuzu graph of 200 synthetic patients, the Fastify server with 18 clinical tools, the React chat with the Sigma.js graph view, and the document templates. Its AI layer was Claude (through the Claude CLI and MCP) and local models through Ollama, and patient identities were sent to the model as they were.

**What we built during the hackathon (from Nov 25, 2026).** We replaced that AI layer with Firebase AI Logic hybrid inference (Gemini Nano on the device, Gemini in the cloud, App Check), and built the privacy design described above: on-device de-identification of questions and tool results, on-device answers for simple lookups with a published routing evaluation, the "What left this device" panel, the confirm-before-sending fallback without Nano, placeholder-based documents filled in locally, a refreshed UI and the Vercel deployment config.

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

## Tests

```bash
npm test
```

### Measuring the routing

`src/ui/lib/assistant/route-eval.json` has 28 questions about patients in the bundled database, written before Nano's routing prompt and kept out of its examples. `scripts/route-eval.mjs` runs them through the app's own routing code with the real on-device model, in headless Chrome. It needs a Chrome profile where Gemini Nano is already downloaded, and the dev server running:

```bash
npm run ui:dev
node scripts/route-eval.mjs --profile /path/to/chrome-profile-with-nano
```

Two runs on a laptop with integrated graphics (AMD Radeon Vega, Chrome 154), about 5 s per decision:

| | Run 1 | Run 2 |
|---|---|---|
| Routed as expected (2 "either" questions not scored) | 22/26 (one of them because Nano failed and the question fell back to the cloud) | 21/26 |
| Simple lookups sent to the right section | 10/14 | 10/14 |
| Simple lookups sent to the cloud instead (slower, still correct) | 2 | 2 |
| Simple lookups sent to a different section ("weight" to vitals or overview) | 2 | 2 |
| Questions needing the cloud kept on the device | 0/12 | 1/12 |

The one in run 2 was "What procedures did … have at her last visit?", answered with the patient's conditions. Nothing left the device, but the answer didn't fit; the doctor sees which section Nano chose and can ask cloud Gemini instead. Nano's decisions vary between runs (5 of the 28 questions were routed differently in run 2, with the same code and prompt), and 28 questions is a small set, so treat these as rough numbers.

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

## License

[Apache License 2.0](LICENSE).
