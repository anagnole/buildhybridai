# #BuildHybridAI 2026

Our entry to #BuildHybridAI 2026, Google's Firebase AI Logic hackathon on Devpost: https://firebasehybridaihackathon.devpost.com/ (challenge 31808). Set up on Tue 24 Nov 2026, late in the contest: submissions opened 11 Nov. `buildhybridai` is the folder and GitHub repo name (https://github.com/anagnole/buildhybridai, private, created 25 Nov). GitHub user `lasdasx` was invited as a collaborator with write access on 25 Nov; whether they join as a Devpost teammate is not settled.

The starting point is the EHR Clinical Assistant demo from the user's thesis, cloned into this folder with its history (see "Starting point"). Nothing is adapted yet: the plan is to be agreed with the user first.

Details and quotes: `docs/hackathon/devpost-2026-11-24.md` (rules, FAQ, updates, read in Chrome on 24 Nov) and `docs/hackathon/firebase-ai-logic-hybrid-web.md` (Firebase and Chrome docs). Re-check the live pages before relying on a detail.

## Deadline

All Devpost times are PT (UTC-8). Athens is UTC+2, so add 10 hours.

- **Submissions close Mon 30 Nov 14:00 PT = Tue 1 Dec 00:00 Athens.** Fixed, no extensions. Commits pushed after it are not evaluated.
- Quota account Sprint 3 (last): request by **Wed 25 Nov 10:00 PT = 20:00 Athens**, account arrives Fri 27 Nov, valid 4 days. Only needed for billing-required models.
- Judging 10 to 16 Dec; the app and repo must stay up and free to use until then. Winners on or around 21 Dec.
- Organisers' suggested week: lock features Tue 24, video script Wed 25, record and upload Fri 27 (YouTube processing can take hours), polish and submit Sat 28 to Sun 29.

## The challenge

- A generative AI app whose AI inference all goes through **Firebase AI Logic**, using both on-device and cloud inference. "Don't call other model APIs directly." So the Claude CLI and Ollama backends in the current code cannot stay in the submitted app.
- Platforms: Web (Chrome web app or extension) with Gemini Nano 4, Android with Gemini Nano 4, iOS with Apple Foundation Models. Multi-platform preferred, one is enough. No desktop apps.
- App Check is required (debug tokens accepted). Remote Config, Firestore, Authentication encouraged.
- Judges score how effectively we use hybrid inference. Modes can differ per feature; the FAQ's own example is keeping sensitive data on-device only, which fits clinical data.
- Prizes: Grand $10k, runners-up $7k and $4k, Best Web/Chrome, Best Android, Best iOS $3k each. One grand plus at most one "Best of" per project.
- Judging: pass/fail check of requirements, then four equal criteria scored 1 to 5: Technological Implementation, Design (a complete product, not a proof of concept), Potential Impact (a specific real audience and problem), Quality of the Idea (creative, non-obvious use of hybrid). Ties broken in that order. AI-assisted analysis may be used; judges may go by the video and text alone.

## Submission checklist

- [ ] Devpost: registered for the hackathon (the user does this; Chrome was not logged in to Devpost on 24 Nov)
- [ ] Platform(s) selected
- [ ] Text: how we use Firebase AI Logic, features, value proposition
- [ ] Existing-app disclosure: pre-existing code named, plus a summary of what was built after 11 Nov
- [ ] Public GitHub repo with an open source licence detected in About (Apache-2.0 preferred), full source, assets, run instructions, Firebase AI Logic imported and called at runtime
- [ ] Demo video, at most 3 min, public on YouTube, English; first 30 s: who it is for, the problem, how Firebase AI Logic makes it work; hybrid features shown early
- [ ] Hosted URL (strongly encouraged) plus testing instructions and any test login
- [ ] No production keys, Google Cloud secrets, App Check debug tokens, .env files or PII anywhere in the repo or form

## Starting point: the EHR Clinical Assistant

- Source: `~/Projects/ehr-clinical-assistant` (GitHub `anagnole/ehr-clinical-assistant-private`, private). Cloned here on 24 Nov with its two commits from 24 Jun 2026; the `origin` remote was removed so nothing pushes to the old repo. Those commits are the pre-existing work to disclose; everything after them is hackathon work.
- What it is: a doctor-facing chat over a synthetic EHR knowledge graph, with a Sigma.js graph view that grows as the assistant calls tools. Fastify API, React 19 UI, embedded Kuzu graph DB, 18 clinical tools in `src/api/tools.ts` (patient lookup, cohorts, labs, temporal reasoning, adherence), document generation from templates (SOAP note, referral letter, medication reconciliation). Demo video: https://youtu.be/X7BhfGabk70
- Inference today: `src/api/claude-process.ts` routes to the Claude CLI with the tools over MCP (`src/mcp-ehr`, `start-mcp-ehr.sh`) or to Ollama with native tool calls, via the user's `@anagnole/claude-cli-wrapper`. The Ollama path (TOOL_DEFS plus executeTool) is the closer model for Gemini function calling.
- Data: `data/ehr-tier200.kuzu` (94 MB, tracked in git), built 22 Apr 2026 from the thesis pipeline (`~/Projects/ThesisBrainifai`). Checked on 24 Nov: 200 patients, 9,028 encounters, 1,183 providers; every patient and provider name has Synthea's numeric suffixes (for example "Jayson808 Baumbach677"), so it is Synthea synthetic data, not real patients. Organisations are real Massachusetts facility names and public phone numbers, which Synthea takes from public directories. No secrets found in the git history.
- Related prior work: public repo `anagnole/sql-vs-graph-ehr-rag` (the thesis graph vs SQL benchmark) and the thesis itself in `~/Projects/ThesisBrainifai`.

## What hybrid means for this app (from the docs)

- On-device (Gemini Nano in Chrome, web): single-turn text, text plus JPEG/PNG, structured JSON output, streaming. About 9,216 tokens. **No function calling, no multi-turn chat.**
- Cloud (Gemini via Firebase AI Logic): function calling, chat, everything else. Free models: `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`.
- `response.inferenceSource` tells which path answered, so the UI can show it.
- So the 18-tool agent loop is a cloud feature. On-device work has to be single-shot: picking a tool with structured output, drafting or summarising from data we hand it, redacting identifiers, classifying.

## Open decisions (to discuss with the user, nothing built yet)

1. Platform: Web (Chrome) is the natural fit for the existing React app. Android or iOS would be a new app.
2. The hybrid split. Candidates: identifiers stay on the device (on-device redaction or pseudonyms before anything reaches the cloud model, names put back locally); on-device drafting of notes and letters; on-device single-tool lookups via structured output that work offline, with the multi-step cohort questions going to the cloud.
3. Where the graph runs: keep the Node API (needs hosting that stays up to 16 Dec) or move Kuzu into the browser with `kuzu-wasm` 0.11.3 (same version as the DB file, untested), which would make the app a static site on Firebase Hosting and keep the records on the device.
4. Which other Firebase products: Auth for a doctor login, Firestore for saved conversations or documents, Remote Config for model names and modes.
5. Repo: stays private now; must be public with a licence by the deadline. Name, and whether this CLAUDE.md and `docs/hackathon/` go in the public repo.
6. Quota account: only for billing-required models. Probably not needed for a text app; decide before Wed 20:00 Athens.
7. IP: the rules want the submission solely owned by the entrant. The assistant grew out of the thesis; confirm the university claims no rights in it.

## Working rules

- Claude never commits or pushes; the user reviews and commits.
- Never register, sign in, post or submit anywhere on the user's behalf.
- Keys, App Check debug tokens and Firebase service accounts live outside the repo (for example `~/.config/buildhybridai/`), never in git.
- Only synthetic data; no real patient data ever enters this repo.
