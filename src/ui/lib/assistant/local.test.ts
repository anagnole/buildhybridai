/**
 * Tests for the local path. Run with: npm test
 *
 * These cover the parts that are code: the one-patient rule, checking Gemini
 * Nano's JSON, and building answers from tool results. How well Nano routes
 * is measured against the real model with route-eval.json.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PrivacySession, type DirectoryEntry } from "../privacy/session.js";
import {
  answerLocally,
  findSinglePatient,
  NotLocal,
  routeFromDecision,
  type LocalRoute,
  type NanoRouteDecision,
  type PatientMatch,
} from "./local.js";

const MARIA = "11111111-1111-1111-1111-111111111111";
const JOHN = "22222222-2222-2222-2222-222222222222";
const JANE = "33333333-3333-3333-3333-333333333333";
const JANE2 = "44444444-4444-4444-4444-444444444444";
const BAUMBACH = "55555555-5555-5555-5555-555555555555";

const DIRECTORY: DirectoryEntry[] = [
  { patient_id: MARIA, first_name: "Maria", last_name: "Lopez", birth_date: "1960-03-02", city: "Boston" },
  { patient_id: JOHN, first_name: "John", last_name: "Smith", birth_date: "1950-07-15", city: "Quincy" },
  { patient_id: JANE, first_name: "Jane", last_name: "Doe", birth_date: "1980-01-01", city: "Salem" },
  { patient_id: JANE2, first_name: "Jane", last_name: "Doe", birth_date: "1990-01-01", city: "Lynn" },
  { patient_id: BAUMBACH, first_name: "Jayson808", last_name: "Baumbach677", birth_date: "2012-05-18", city: "Boston" },
];

const session = () => new PrivacySession(DIRECTORY, -100, ["diabetes", "hypertension", "metformin"]);

function patient(q: string): PatientMatch {
  const r = findSinglePatient(q, session());
  assert.equal(r.kind, "patient", `expected one patient in "${q}", got: ${"reason" in r ? r.reason : ""}`);
  return r as PatientMatch;
}

function notOnePatient(q: string): string {
  const r = findSinglePatient(q, session());
  assert.equal(r.kind, "cloud", `expected no single patient in "${q}"`);
  return (r as { reason: string }).reason;
}

function route(q: string, d: NanoRouteDecision): LocalRoute {
  const r = routeFromDecision(patient(q), d);
  assert.equal(r.kind, "local", `expected local, got: ${r.reason}`);
  return r as LocalRoute;
}

// ─── Step 1: exactly one patient ─────────────────────────────────────────

test("finds one patient by full name, any case, possessive, or Last, First", () => {
  assert.equal(patient("Is Maria Lopez still on insulin?").patientId, MARIA);
  assert.equal(patient("is maria lopez still on insulin?").patientId, MARIA);
  assert.equal(patient("Maria Lopez's potassium").patientId, MARIA);
  assert.equal(patient("Lopez, Maria: current meds").patientId, MARIA);
  assert.equal(patient("Anything new with Mrs Lopez?").patientId, MARIA);
});

test("finds one patient by record ID, Synthea suffixed name, or graph context chip", () => {
  assert.equal(patient(`meds for ${MARIA}`).patientId, MARIA);
  assert.equal(patient("Baumbach677 vitals").patientId, BAUMBACH);
  assert.equal(patient("Jayson Baumbach vitals").patientId, BAUMBACH);
  assert.equal(patient(`Context: [Patient: Maria Lopez (id: ${MARIA})]\n\nIs she still on insulin?`).patientId, MARIA);
});

test("Nano gets the question without the patient's name", () => {
  assert.equal(patient("Is Maria Lopez still on insulin?").plainQuestion, "Is the patient still on insulin?");
  assert.equal(patient("Maria Lopez's potassium").plainQuestion, "the patient's potassium");
});

test("no patient, a first name only, several patients, or an ambiguous name never reach the local path", () => {
  assert.match(notOnePatient("Is she still on insulin?"), /doesn't name a patient/);
  assert.match(notOnePatient("Is Maria still on insulin?"), /doesn't name a patient/);
  assert.match(notOnePatient("How many patients have diabetes?"), /doesn't name a patient/);
  assert.match(notOnePatient("Compare Maria Lopez and John Smith"), /more than one patient/);
  assert.match(notOnePatient("Is Jane Doe on insulin?"), /matches 2 patients/);
  assert.match(notOnePatient(`Context: [Patient: Maria Lopez (id: ${MARIA})]\n\nand John Smith?`), /more than one patient/);
  assert.match(notOnePatient(`Context: [Condition: Diabetes (id: 44054006)]\n\nMaria Lopez meds`), /condition as context/);
  assert.match(notOnePatient('Using template "SOAP note":\n\nMaria Lopez'), /template/);
});

// ─── Step 2: checking Nano's decision ────────────────────────────────────

test("a well-formed local decision becomes a route", () => {
  const r = route("Is Maria Lopez still on insulin?", { route: "local", section: "medications", test: "", current_only: true });
  assert.equal(r.section, "medications");
  assert.equal(r.activeOnly, true);
  assert.equal(r.patientId, MARIA);
  assert.match(r.reason, /Gemini Nano judged that the medications section .*Maria Lopez/);

  const lab = route("Maria Lopez TSH", { route: "local", section: "lab", test: "thyroid stimulating hormone", current_only: true });
  assert.equal(lab.test, "thyroid stimulating hormone");
  assert.equal(route("all meds ever, Maria Lopez", { route: "local", section: "medications", test: "", current_only: false }).activeOnly, false);
});

test("cloud, malformed or unknown decisions go to the cloud", () => {
  const m = patient("Maria Lopez meds");
  for (const d of [
    { route: "cloud", section: "none", test: "", current_only: true },
    { route: "local", section: "procedures", test: "", current_only: true },
    { route: "local", section: "none", test: "", current_only: true },
    { route: "LOCAL", section: "medications" },
    {},
  ]) {
    assert.equal(routeFromDecision(m, d as NanoRouteDecision).kind, "cloud", JSON.stringify(d));
  }
});

// ─── Answers from tool results ───────────────────────────────────────────

function fakeTools(results: Record<string, unknown>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    callTool: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      const key = typeof args.code === "string" ? `${name}:${args.code}` : name;
      return results[key] ?? [];
    },
  };
}

const meds = (current = true) => route("Maria Lopez meds", { route: "local", section: "medications", test: "", current_only: current });
const lab = (test: string) => route("Maria Lopez lab", { route: "local", section: "lab", test, current_only: true });

test("medications: active filter, one row per drug, newest first, name only in the markdown", async () => {
  const tools = fakeTools({
    get_medications: [
      { description: "Metformin 500 MG", start_date: "2019-01-01", stop_date: null },
      { description: "Metformin 500 MG", start_date: "2021-05-01", stop_date: null },
      { description: "Lisinopril 10 MG", start_date: "2020-02-02", stop_date: null },
    ],
  });
  const a = await answerLocally(meds(), tools);
  assert.deepEqual(tools.calls, [{ name: "get_medications", args: { patient_id: MARIA, active: true } }]);
  assert.match(a.markdown, /\*\*Maria Lopez\*\* has 2 current medications/);
  assert.ok(a.markdown.indexOf("Metformin") < a.markdown.indexOf("Lisinopril"), "newest first");
});

test("all medications include stop dates", async () => {
  const tools = fakeTools({ get_medications: [{ description: "Amoxicillin", start_date: "2018-01-01", stop_date: "2018-01-10" }] });
  const a = await answerLocally(meds(false), tools);
  assert.deepEqual(tools.calls[0].args, { patient_id: MARIA });
  assert.match(a.markdown, /\| Stopped \|/);
});

test("common lab names map to codes without a search", async () => {
  for (const [name, code] of [["hemoglobin a1c", "4548-4"], ["HbA1c", "4548-4"], ["LDL cholesterol", "18262-6"], ["body weight", "29463-7"], ["potassium", "2823-3"]]) {
    const tools = fakeTools({});
    await answerLocally(lab(name), tools);
    assert.equal(tools.calls[0].name, "get_labs", name);
    assert.equal(tools.calls[0].args.code, code, name);
  }
});

test("other lab names go through the database's concept search", async () => {
  const tools = fakeTools({
    find_observation_concepts: [
      { code: "3016-3", description: "Thyrotropin [Units/volume] in Serum or Plasma" },
      { code: "2502-3", description: "Iron saturation" },
    ],
    "get_labs:3016-3": [{ code: "3016-3", value: "2.1", units: "mIU/L", date: "2025-01-01" }],
  });
  const a = await answerLocally(lab("thyrotropin"), tools);
  assert.deepEqual(tools.calls.map((c) => c.name), ["find_observation_concepts", "get_labs"]);
  assert.match(a.markdown, /2\.1 mIU\/L \| 2025-01-01/);
});

test("a lab test the record doesn't have is handed back to the cloud", async () => {
  await assert.rejects(answerLocally(lab("ferritin"), fakeTools({ find_observation_concepts: [] })), NotLocal);
});

test("blood pressure joins systolic and diastolic by date; other tests are never merged", async () => {
  const bp = fakeTools({
    "get_labs:8480-6": [{ code: "8480-6", value: "135", units: "mm[Hg]", date: "2025-01-01" }],
    "get_labs:8462-4": [{ code: "8462-4", value: "88", units: "mm[Hg]", date: "2025-01-01" }],
  });
  assert.match((await answerLocally(lab("blood pressure"), bp)).markdown, /135\/88 mm\[Hg\] \| 2025-01-01/);

  const creat = fakeTools({
    "get_labs:2160-0": [{ code: "2160-0", description: "Creatinine in Serum", value: "2.0", units: "mg/dL", date: "2026-01-15" }],
    "get_labs:38483-4": [{ code: "38483-4", description: "Creatinine in Blood", value: "1.8", units: "mg/dL", date: "2026-01-15" }],
  });
  const a = await answerLocally(lab("creatinine"), creat);
  assert.doesNotMatch(a.markdown, /2\.0\/1\.8/);
  assert.match(a.markdown, /2\.0 mg\/dL \| Creatinine in Serum/);
});

test("recent labs in general: latest value per test, lab and vitals only", async () => {
  const tools = fakeTools({
    get_labs: [
      { code: "2345-7", description: "Glucose", value: "90", units: "mg/dL", category: "laboratory", date: "2025-01-01" },
      { code: "2345-7", description: "Glucose", value: "110", units: "mg/dL", category: "laboratory", date: "2024-01-01" },
      { code: "72166-2", description: "Tobacco smoking status", value: "Never", units: "", category: "social-history", date: "2025-01-01" },
    ],
  });
  const a = await answerLocally(lab(""), tools);
  assert.match(a.markdown, /Glucose \| 90 mg\/dL \| 2025-01-01/);
  assert.doesNotMatch(a.markdown, /110|Tobacco/);
});

test("vitals, age and overview", async () => {
  const seen: string[] = [];
  await answerLocally(route("Maria Lopez vitals", { route: "local", section: "vitals", test: "", current_only: true }), {
    ...fakeTools({}),
    onToolCall: (t, args) => seen.push(`${t}:${args.code}`),
  });
  assert.ok(seen.includes("get_labs:8480-6") && seen.includes("get_labs:8867-4"));

  const age = await answerLocally(
    route("John Smith age", { route: "local", section: "age", test: "", current_only: true }),
    fakeTools({ get_patient_age: { age_years: 76, birth_date: "1950-07-15", deceased: false } }),
  );
  assert.equal(age.markdown, "**John Smith** is 76 years old (born 1950-07-15).");

  const s = await answerLocally(
    route("John Smith overview", { route: "local", section: "overview", test: "", current_only: true }),
    fakeTools({
      get_patient_summary: { patient: { gender: "M", birth_date: "1950-07-15" } },
      get_diagnoses: [{ description: "Hypertension", start_date: "2010-01-01" }],
      get_medications: [{ description: "Lisinopril 10 MG", start_date: "2010-02-01" }],
      get_patient_age: { age_years: 76, deceased: false },
    }),
  );
  assert.match(s.markdown, /76-year-old male/);
});

test("a tool error fails the local answer instead of showing an empty table", async () => {
  await assert.rejects(answerLocally(meds(), { callTool: async () => ({ error: "database is locked" }) }), /database is locked/);
});
