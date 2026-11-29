#!/usr/bin/env node
/**
 * Measures how Gemini Nano routes questions (local vs cloud), using the app's
 * own code and the real on-device model.
 *
 * It starts headless Chrome with a profile that already has Gemini Nano
 * downloaded, opens the dev server, imports the app's routing modules in the
 * page, and runs every question in src/ui/lib/assistant/route-eval.json.
 * Nothing is sent to the cloud: only the routing decision is made.
 *
 *   npm run ui:dev                     # in another terminal
 *   node scripts/route-eval.mjs --profile /path/to/chrome-profile-with-nano
 *
 * Options: --url (default http://localhost:4401), --port (default 9341),
 * --out results.json. Close any Chrome window using the same profile first.
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: opts } = parseArgs({
  options: {
    profile: { type: "string" },
    url: { type: "string", default: "http://localhost:4401" },
    port: { type: "string", default: "9341" },
    out: { type: "string" },
  },
});
if (!opts.profile) {
  console.error("Usage: node scripts/route-eval.mjs --profile <Chrome profile dir with Gemini Nano>");
  process.exit(2);
}

try {
  await fetch(opts.url);
} catch {
  console.error(`The app isn't running at ${opts.url}. Start it first with: npm run ui:dev`);
  process.exit(2);
}

const questions = JSON.parse(readFileSync(new URL("../src/ui/lib/assistant/route-eval.json", import.meta.url), "utf8")).questions;
const chrome = spawn(
  "google-chrome",
  ["--headless=new", `--remote-debugging-port=${opts.port}`, `--user-data-dir=${opts.profile}`, "about:blank"],
  { stdio: "ignore" },
);
// Close headless Chrome however the script ends, including on errors.
process.on("exit", () => chrome.kill());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stop = (code) => process.exit(code);

let targets;
for (let i = 0; i < 80 && !targets; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${opts.port}/json`)).json(); } catch { await sleep(250); }
}
if (!targets) { console.error("Chrome didn't start. Is the profile open in another Chrome window?"); stop(1); }

const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id) pending.get(m.id)?.(m); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const run = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? "page error");
  return r.result?.result?.value;
};

await send("Page.navigate", { url: opts.url });
await sleep(4000);
await run(`(async () => {
  window.od = await import("/lib/privacy/on-device.ts");
  window.lc = await import("/lib/assistant/local.ts");
  const { PrivacySession } = await import("/lib/privacy/session.ts");
  const api = await import("/lib/api.ts");
  window.sess = new PrivacySession(await api.fetchPatientDirectory(), undefined, await api.fetchClinicalVocabulary());
})()`);
const availability = await run(`od.checkOnDevice()`);
if (availability !== "available") { console.error(`Gemini Nano is "${availability}" in this profile.`); stop(1); }
console.log("Loading Gemini Nano…", await run(`(async () => { const t = performance.now(); await od.routeOnDevice("hello"); return Math.round(performance.now() - t) + " ms"; })()`));

const results = [];
for (const { q, expect } of questions) {
  const r = await run(`(async () => {
    const m = lc.findSinglePatient(${JSON.stringify(q)}, sess);
    if (m.kind === "cloud") return { got: "cloud", why: "rule: " + m.reason };
    const t = performance.now();
    let d;
    try { d = await od.routeOnDevice(m.plainQuestion); } catch (e) { return { got: "cloud", why: "Nano error: " + e.message }; }
    const route = lc.routeFromDecision(m, d);
    return { got: route.kind === "local" ? "local:" + route.section : "cloud", test: route.test, raw: d, ms: Math.round(performance.now() - t) };
  })()`);
  const verdict = expect === "either" ? "either" : r.got === expect ? "OK" : "MISS";
  results.push({ q, expect, verdict, ...r });
  console.log(`[${verdict}] ${q}\n    expected ${expect}, got ${r.got}${r.test ? ` (${r.test})` : ""}${r.ms ? `, ${r.ms} ms` : ""}${r.why ? ` (${r.why})` : ""}`);
}

const scored = results.filter((r) => r.verdict !== "either");
const local = scored.filter((r) => r.expect.startsWith("local"));
const cloud = scored.filter((r) => r.expect === "cloud");
console.log(`\n${scored.filter((r) => r.verdict === "OK").length}/${scored.length} routed as expected (${results.length - scored.length} "either" not scored)`);
console.log(`  simple lookups to the right section: ${local.filter((r) => r.verdict === "OK").length}/${local.length}`);
console.log(`  simple lookups sent to the cloud instead (slower, still safe): ${local.filter((r) => r.got === "cloud").length}`);
console.log(`  simple lookups sent to the wrong section: ${local.filter((r) => r.got !== "cloud" && r.verdict === "MISS").length}`);
console.log(`  reasoning questions kept local (should be 0): ${cloud.filter((r) => r.got !== "cloud").length}/${cloud.length}`);
if (opts.out) writeFileSync(opts.out, JSON.stringify(results, null, 1));
stop(0);
