# Firebase AI Logic hybrid inference on the web: research notes

Gathered 24 Nov 2026 from the Firebase and Chrome docs. Sources:

- https://firebase.google.com/docs/ai-logic/hybrid/web/get-started
- https://firebase.google.com/docs/ai-logic/hybrid/web/configuration-options
- https://firebase.google.com/docs/ai-logic/hybrid
- https://firebase.google.com/docs/ai-logic/models (long page, the tail was only skimmed)
- https://firebase.google.com/docs/ai-logic/function-calling
- https://firebase.google.com/docs/ai-assistance/agent-skills
- https://firebase.google.com/docs/app-check/web/recaptcha-provider
- https://developer.chrome.com/docs/ai/prompt-api (updated 21 Oct 2026)

Not read yet: structured output, the App Check debug provider page, quotas and rate limits, the hybrid prompting guide.

## Setup

- `npm install firebase` (13.4.0 on npm today), import from `firebase/ai`. On-device needs SDK 12.5.0+ and Chrome desktop 139+.

```ts
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode } from "firebase/ai";
const ai = getAI(firebaseApp, { backend: new GoogleAIBackend() });
const model = getGenerativeModel(ai, { mode: InferenceMode.PREFER_ON_DEVICE });
```

- Modes: `PREFER_ON_DEVICE`, `ONLY_ON_DEVICE` (throws if unavailable), `PREFER_IN_CLOUD`, `ONLY_IN_CLOUD`.
- `inCloudParams: { model, generationConfig }` and `onDeviceParams: { createOptions: { expectedInputs, expectedOutputs, initialPrompts } }` (system prompt goes in `initialPrompts`).
- Backend: Gemini Developer API (`GoogleAIBackend`) is the free, recommended start. The Vertex/Agent Platform backend needs billing.
- `model.initializeDeviceModel(progressCallback)` must run after a user gesture and before `generateContent()`. The callback gets download progress as a fraction.
- Which path answered: `result.response.inferenceSource` is `ON_DEVICE` or `IN_CLOUD` (PREFER modes, SDK 12.5.0+). Good for a visible device/cloud badge in the UI.
- Fallback is decided by the mode, model availability and feature support. PREFER modes do not wait for a download in progress. Nothing documented about falling back on errors or input size.

## What runs on-device (web)

| Feature | On-device | Notes |
|---|---|---|
| Single-turn text, streaming or not | yes | |
| Text plus JPEG/PNG image | yes | inline data only, no file URLs |
| Structured output (JSON schema, enums) | yes | |
| Multi-turn chat | no | falls back to cloud in PREFER modes |
| **Function calling / tools**, code execution, URL context, grounding | **no** | "not yet supported" on-device; PREFER_ON_DEVICE falls back to cloud |
| Audio, video, PDF, other image types, image generation | no | cloud fallback in PREFER modes |
| countTokens, Live API, server prompt templates | no | not supported in hybrid at all |

- On-device token limit: **9,216 tokens** (Firebase page). Chrome exposes `session.contextWindow` and `contextUsage`.
- Function calling (cloud only) uses `getGenerativeModel(ai, { model, tools })` and `model.startChat()` / `chat.sendMessage()`. Models with function calling include `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash-lite` (all billing not required) and the billing-required `gemini-4-neon`, `gemini-4-carbon`.

Consequence for the EHR assistant: the multi-step agent loop with 18 graph tools can only run in the cloud. On-device Nano can do single-shot jobs: structured output (for example picking one tool and its arguments), summarising or drafting from data we hand it, redacting, classifying, all within about 9k tokens.

## The on-device model in Chrome

- Chrome's Prompt API ("the Gemini Nano model in Chrome"): `LanguageModel.availability()` returns `available`, `downloadable`, `downloading` or `unavailable`; `LanguageModel.create({ monitor })` starts the download after user activation. Pass the same options to `availability()` as to `prompt()`.
- Flags: the Firebase guide says enable `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`. The hackathon FAQ says search chrome://flags for "Gemma 4 for Built-in AI". Check both on the demo machine.
- Hardware (Chrome): macOS 13+, Windows 10/11, Linux or Chromebook Plus; no Android Chrome or iOS. At least 22 GB free on the Chrome profile volume (model removed below 10 GB). GPU with more than 4 GB VRAM, or CPU path with 16 GB RAM and 4 cores. Unmetered network for the download.
- This Mac: Apple M4 Pro, 48 GB RAM, 139 GB free, macOS 27.2, Chrome 158. Meets the listed requirements; on-device not tested yet.

## App Check (web)

- reCAPTCHA Enterprise recommended for new integrations (10,000 assessments a month free), or `ReCaptchaV3Provider`.
- Local development: set `self.FIREBASE_APPCHECK_DEBUG_TOKEN = true` before `initializeAppCheck(...)`, copy the token from the console, register it under App Check > Apps > Manage debug tokens. Do not add localhost to the reCAPTCHA domains. Keep the token out of the repo.
- The App Check APIs tab must show Firebase AI Logic as enforced.

## Free models (Gemini Developer API, "billing not required")

`gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash-lite` (the SDK 13 default cloud model), `gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts`, `gemini-3.1-flash-live-preview`, `gemini-2.5-flash-native-audio-preview-12-2025`. Billing required: `gemini-4-neon`, `gemini-4-carbon`, all image models. Free-tier rate limits not checked yet; an agent loop that makes many tool calls per question could hit them.

## Firebase Agent Skills for Claude Code

```
claude plugin marketplace add firebase/agent-skills
claude plugin install firebase@firebase
```

Relevant skill: `firebase-ai-logic-basics`. The docs also suggest the Firebase MCP server. Not installed; ask first.

## Samples

No official hybrid web sample found. Chrome has Prompt API demos (https://chrome.dev/web-ai-demos/prompt-api-playground/) and an extension sample (GoogleChrome/chrome-extensions-samples, functional-samples/ai.gemini-on-device). The Build Session sample is Android only.

## Kuzu in the browser

Kuzu stopped at 0.11.3 (Oct 2025, project archived). `kuzu-wasm` 0.11.3 is on npm, the same version as the `kuzu` Node package the app uses, so the bundled `data/ehr-tier200.kuzu` (94 MB) could in principle load in the browser. Untested.
