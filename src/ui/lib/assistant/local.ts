/**
 * The fully local path: simple one-patient lookups are answered on this
 * device, without sending anything to the cloud.
 *
 * Two steps decide it. A rule checks that the question names exactly one
 * patient from the record (a model must not pick whose data is read). Then
 * Gemini Nano, on this device, decides whether one section of that patient's
 * record answers the question, and which (see on-device.ts). Without Nano,
 * every question goes to the cloud as before.
 *
 * The answer is the record's data, not text Nano writes: in testing, Nano's
 * written answers sometimes named drugs that weren't in the record.
 */
import type { PrivacySession } from "../privacy/session.js";

export type LocalSection = "medications" | "conditions" | "lab" | "vitals" | "age" | "overview";
export const LOCAL_SECTIONS: LocalSection[] = ["medications", "conditions", "lab", "vitals", "age", "overview"];

export interface LabTest {
  label: string;
  codes: string[];
  /** Codes measured together and shown as one value (systolic/diastolic). */
  paired?: boolean;
}

/** One patient named in the question; the question is a candidate for the local path. */
export interface PatientMatch {
  kind: "patient";
  patientId: string;
  patientName: string;
  /** The question with the patient's name replaced by "the patient", for Gemini Nano. */
  plainQuestion: string;
}

export interface LocalRoute {
  kind: "local";
  section: LocalSection;
  patientId: string;
  patientName: string;
  /** Only current medications / active conditions. */
  activeOnly: boolean;
  /** For section "lab": the test as Nano named it. */
  test: string;
  plainQuestion: string;
  reason: string;
}

export interface CloudRoute {
  kind: "cloud";
  reason: string;
}

/** What Gemini Nano returns for a question (see ROUTE_SCHEMA in on-device.ts). */
export interface NanoRouteDecision {
  route?: unknown;
  section?: unknown;
  test?: unknown;
  current_only?: unknown;
}

// ─── Lab names ───────────────────────────────────────────────────────────

/**
 * Common lab names → LOINC codes in the database. Not used for routing: only
 * to turn the test Nano named into codes. Names not listed here go to the
 * database's concept search.
 */
const KNOWN_TESTS: [string, LabTest][] = ([
  ["blood pressure", { label: "Blood pressure", codes: ["8480-6", "8462-4"], paired: true }],
  ["hemoglobin a1c", { label: "HbA1c", codes: ["4548-4"] }],
  ["glycated hemoglobin", { label: "HbA1c", codes: ["4548-4"] }],
  ["hba1c", { label: "HbA1c", codes: ["4548-4"] }],
  ["a1c", { label: "HbA1c", codes: ["4548-4"] }],
  ["total cholesterol", { label: "Total cholesterol", codes: ["2093-3"] }],
  ["ldl cholesterol", { label: "LDL cholesterol", codes: ["18262-6"] }],
  ["hdl cholesterol", { label: "HDL cholesterol", codes: ["2085-9"] }],
  ["low density lipoprotein", { label: "LDL cholesterol", codes: ["18262-6"] }],
  ["high density lipoprotein", { label: "HDL cholesterol", codes: ["2085-9"] }],
  ["cholesterol", { label: "Cholesterol", codes: ["2093-3", "18262-6", "2085-9"] }],
  ["ldl", { label: "LDL cholesterol", codes: ["18262-6"] }],
  ["hdl", { label: "HDL cholesterol", codes: ["2085-9"] }],
  ["triglyceride", { label: "Triglycerides", codes: ["2571-8"] }],
  ["glucose", { label: "Glucose", codes: ["2345-7", "2339-0"] }],
  ["blood sugar", { label: "Glucose", codes: ["2345-7", "2339-0"] }],
  ["creatinine", { label: "Creatinine", codes: ["2160-0", "38483-4"] }],
  ["glomerular filtration", { label: "eGFR", codes: ["33914-3"] }],
  ["egfr", { label: "eGFR", codes: ["33914-3"] }],
  ["gfr", { label: "eGFR", codes: ["33914-3"] }],
  ["potassium", { label: "Potassium", codes: ["2823-3", "6298-4"] }],
  ["sodium", { label: "Sodium", codes: ["2951-2", "2947-0"] }],
  ["body mass index", { label: "BMI", codes: ["39156-5"] }],
  ["bmi", { label: "BMI", codes: ["39156-5"] }],
  ["weight", { label: "Weight", codes: ["29463-7"] }],
  ["height", { label: "Height", codes: ["8302-2"] }],
  ["heart rate", { label: "Heart rate", codes: ["8867-4"] }],
  ["pulse", { label: "Heart rate", codes: ["8867-4"] }],
  ["respiratory rate", { label: "Respiratory rate", codes: ["9279-1"] }],
  ["temperature", { label: "Temperature", codes: ["8310-5"] }],
  ["hemoglobin", { label: "Hemoglobin", codes: ["718-7"] }],
] as [string, LabTest][]).sort((a, b) => b[0].length - a[0].length);

const VITALS: LabTest[] = [
  { label: "Blood pressure", codes: ["8480-6", "8462-4"], paired: true },
  { label: "Heart rate", codes: ["8867-4"] },
  { label: "Respiratory rate", codes: ["9279-1"] },
  { label: "Temperature", codes: ["8310-5"] },
  { label: "Weight", codes: ["29463-7"] },
  { label: "BMI", codes: ["39156-5"] },
];

function knownTest(name: string): LabTest | undefined {
  const n = ` ${name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  return KNOWN_TESTS.find(([key]) => n.includes(` ${key} `))?.[1];
}

const CONTEXT_PREFIX = /^Context:\s*((?:\[[^\]]*\]\s*)+)\n+/;
const CONTEXT_ITEM = /\[([A-Za-z]+):\s*[^\]]*?\(id:\s*([^)]+)\)\]/g;

function cloud(reason: string): CloudRoute {
  return { kind: "cloud", reason };
}

// ─── Step 1: exactly one patient (rule) ──────────────────────────────────

/**
 * The local path needs to know whose record to read, and that must not be a
 * model's guess: the question has to name exactly one patient in the record
 * (full name, "Last, First", a record ID, or a graph context chip).
 */
export function findSinglePatient(question: string, session: PrivacySession): PatientMatch | CloudRoute {
  let text = question.trim();
  if (/^Using template/i.test(text)) return cloud("a document from a template");

  const contextIds: string[] = [];
  const ctx = CONTEXT_PREFIX.exec(text);
  if (ctx) {
    for (const item of ctx[1].matchAll(CONTEXT_ITEM)) {
      if (item[1] !== "Patient") return cloud(`the question has a ${item[1].replace(/^Concept/, "").toLowerCase()} as context`);
      contextIds.push(item[2].trim());
    }
    text = text.slice(ctx[0].length);
  }

  const { mentions } = session.findPatients(text);
  const ambiguous = mentions.find((m) => m.ids.length > 1);
  if (ambiguous) {
    return cloud(`"${text.slice(ambiguous.start, ambiguous.end)}" matches ${ambiguous.ids.length} patients`);
  }
  const ids = new Set([...contextIds, ...mentions.flatMap((m) => m.ids)]);
  if (ids.size === 0) return cloud("it doesn't name a patient from the record");
  if (ids.size > 1) return cloud("it is about more than one patient");
  const [patientId] = ids;
  const patientName = session.patientName(patientId);
  if (!patientName) return cloud("the patient isn't in the local directory");

  let plainQuestion = text;
  for (const m of [...mentions].reverse()) {
    plainQuestion = plainQuestion.slice(0, m.start) + "the patient" + plainQuestion.slice(m.end);
  }
  return { kind: "patient", patientId, patientName, plainQuestion };
}

// ─── Step 2: Gemini Nano's decision ──────────────────────────────────────

/** Checks Nano's JSON. Anything malformed or unexpected goes to the cloud. */
export function routeFromDecision(match: PatientMatch, d: NanoRouteDecision): LocalRoute | CloudRoute {
  if (d.route !== "local") return cloud("Gemini Nano judged that it needs reasoning in the cloud");
  const section = d.section as LocalSection;
  if (!LOCAL_SECTIONS.includes(section)) return cloud("Gemini Nano didn't pick a record section");
  const test = typeof d.test === "string" ? d.test.trim() : "";
  const what = section === "lab" ? (test ? `the ${test} results` : "the recent lab results") : `the ${section} section`;
  return {
    kind: "local",
    section,
    patientId: match.patientId,
    patientName: match.patientName,
    activeOnly: d.current_only !== false,
    test,
    plainQuestion: match.plainQuestion,
    reason: `Gemini Nano judged that ${what} of one patient's record (${match.patientName}) answers it`,
  };
}

/** The local path can't serve this route after all (e.g. no such lab test); send it to the cloud. */
export class NotLocal extends Error {}

// ─── Answer ──────────────────────────────────────────────────────────────

export interface LocalStep {
  tool: string;
  args: Record<string, unknown>;
  ms: number;
}

export interface LocalDeps {
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  onToolCall?: (tool: string, args: Record<string, unknown>) => void;
}

export interface LocalAnswer {
  /** Markdown with real names and dates: it never leaves the device. */
  markdown: string;
  steps: LocalStep[];
}

type Row = Record<string, unknown>;

function rowsOf(v: unknown): Row[] {
  return Array.isArray(v) ? (v.filter((x) => typeof x === "object" && x !== null) as Row[]) : [];
}

function str(v: unknown): string {
  return v === null || v === undefined ? "" : String(v);
}

function cell(v: unknown): string {
  return str(v).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() || "–";
}

function table(head: string[], rows: unknown[][]): string {
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
  ].join("\n");
}

/** One row per description, keeping the most recent start; newest first. */
function latestByDescription(rows: Row[]): Row[] {
  const by = new Map<string, Row>();
  for (const r of rows) {
    const key = str(r.description);
    const prev = by.get(key);
    if (!prev || str(r.start_date) > str(prev.start_date)) by.set(key, r);
  }
  return [...by.values()].sort((a, b) => str(b.start_date).localeCompare(str(a.start_date)));
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function toolError(v: unknown): string | null {
  return typeof v === "object" && v !== null && "error" in v ? str((v as Row).error) : null;
}

/** Turns the test Nano named into LOINC codes: the list above, then the database's concept search. */
async function resolveTest(name: string, run: (tool: string, args: Record<string, unknown>) => Promise<unknown>): Promise<LabTest> {
  const known = knownTest(name);
  if (known) return known;
  const found = rowsOf(await run("find_observation_concepts", { query: name, limit: 5 }));
  const words = name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const matching = found.filter((c) => words.every((w) => str(c.description).toLowerCase().includes(w)));
  if (!matching.length) throw new NotLocal(`no lab test called "${name}" in the record`);
  return { label: name, codes: matching.slice(0, 3).map((c) => str(c.code)) };
}

/** Runs the lookup on the hospital-side server and formats the result. Nothing goes to the cloud. */
export async function answerLocally(route: LocalRoute, deps: LocalDeps): Promise<LocalAnswer> {
  const steps: LocalStep[] = [];
  const run = async (tool: string, args: Record<string, unknown>) => {
    const started = performance.now();
    deps.onToolCall?.(tool, args);
    const result = await deps.callTool(tool, args);
    steps.push({ tool, args, ms: Math.round(performance.now() - started) });
    const err = toolError(result);
    if (err) throw new Error(err);
    return result;
  };
  const id = route.patientId;
  const name = route.patientName;

  switch (route.section) {
    case "medications": {
      const meds = latestByDescription(rowsOf(await run("get_medications", { patient_id: id, ...(route.activeOnly ? { active: true } : {}) })));
      const scope = route.activeOnly ? "current medication" : "medication on record";
      if (!meds.length) return { markdown: `**${name}** has no ${scope}s.`, steps };
      const head = route.activeOnly ? ["Medication", "Started"] : ["Medication", "Started", "Stopped"];
      const rows = meds.map((m) => (route.activeOnly ? [m.description, m.start_date] : [m.description, m.start_date, m.stop_date ?? "ongoing"]));
      return {
        markdown: `**${name}** has ${plural(meds.length, scope)}:\n\n${table(head, rows)}`,
        steps,
      };
    }

    case "conditions": {
      const conds = latestByDescription(rowsOf(await run("get_diagnoses", { patient_id: id, ...(route.activeOnly ? { status: "active" } : {}) })));
      const scope = route.activeOnly ? "active condition" : "condition on record";
      if (!conds.length) return { markdown: `**${name}** has no ${scope}s.`, steps };
      const head = route.activeOnly ? ["Condition", "Since"] : ["Condition", "Since", "Resolved"];
      const rows = conds.map((c) => (route.activeOnly ? [c.description, c.start_date] : [c.description, c.start_date, c.stop_date ?? "active"]));
      return {
        markdown: `**${name}** has ${plural(conds.length, scope)}:\n\n${table(head, rows)}`,
        steps,
      };
    }

    case "lab":
    case "vitals": {
      // No test named: the latest value of every recent test.
      const tests = route.section === "vitals" ? VITALS : route.test ? [await resolveTest(route.test, run)] : [];
      if (tests.length === 0) {
        // Most recent value of each test the patient has had.
        const labs = rowsOf(await run("get_labs", { patient_id: id }))
          .filter((l) => l.category === "laboratory" || l.category === "vital-signs");
        const latest = new Map<string, Row>();
        for (const l of labs) if (!latest.has(str(l.code)) || str(l.date) > str(latest.get(str(l.code))!.date)) latest.set(str(l.code), l);
        const rows = [...latest.values()]
          .sort((a, b) => str(b.date).localeCompare(str(a.date)) || str(a.description).localeCompare(str(b.description)))
          .map((l) => [l.description, `${str(l.value)} ${str(l.units)}`.trim(), l.date]);
        if (!rows.length) return { markdown: `**${name}** has no lab results on record.`, steps };
        return {
          markdown: `Latest value of each test for **${name}**, from their 50 most recent results:\n\n${table(["Test", "Value", "Date"], rows)}`,
          steps,
        };
      }

      const sections: string[] = [];
      for (const test of tests) {
        const results: Row[] = [];
        for (const code of test.codes) results.push(...rowsOf(await run("get_labs", { patient_id: id, code })));
        if (!results.length) {
          sections.push(`**${test.label}**: no results on record.`);
          continue;
        }
        let rows: string[][];
        let head: string[];
        if (test.paired) {
          // Systolic and diastolic taken together: one "120/80" row per date.
          const byDate = new Map<string, Row[]>();
          for (const r of results) byDate.set(str(r.date), [...(byDate.get(str(r.date)) ?? []), r]);
          const dates = [...byDate.keys()].sort().reverse().slice(0, 5);
          const valueOn = (date: string) =>
            byDate.get(date)!
              .sort((a, b) => test.codes.indexOf(str(a.code)) - test.codes.indexOf(str(b.code)))
              .map((r) => str(r.value))
              .join("/") + ` ${str(byDate.get(date)![0].units)}`.trimEnd();
          head = ["Value", "Date"];
          rows = dates.map((d) => [valueOn(d), d]);
        } else {
          // Separate results, e.g. creatinine in serum and in blood: never merged.
          const latest = [...results].sort((a, b) => str(b.date).localeCompare(str(a.date))).slice(0, 5);
          const showTest = new Set(latest.map((r) => str(r.code))).size > 1;
          head = showTest ? ["Value", "Test", "Date"] : ["Value", "Date"];
          rows = latest.map((r) => {
            const value = `${str(r.value)} ${str(r.units)}`.trim();
            return showTest ? [value, str(r.description), str(r.date)] : [value, str(r.date)];
          });
        }
        const n = rows.length;
        sections.push(`**${test.label}**, latest ${n === 1 ? "result" : `${n} results`}:\n\n${table(head, rows)}`);
      }
      return { markdown: `Results for **${name}**:\n\n${sections.join("\n\n")}`, steps };
    }

    case "age": {
      const r = (await run("get_patient_age", { patient_id: id })) as Row;
      const text = r.deceased
        ? `**${name}** died at age ${str(r.age_years)} (born ${str(r.birth_date)}).`
        : `**${name}** is ${str(r.age_years)} years old (born ${str(r.birth_date)}).`;
      return { markdown: text, steps };
    }

    case "overview": {
      const s = (await run("get_patient_summary", { patient_id: id, scope: "demographics" })) as Row;
      const conds = latestByDescription(rowsOf(await run("get_diagnoses", { patient_id: id, status: "active" })));
      const meds = latestByDescription(rowsOf(await run("get_medications", { patient_id: id, active: true })));
      const p = (s.patient ?? s) as Row;
      const age = (await run("get_patient_age", { patient_id: id })) as Row;
      const sex = p.gender === "F" ? "female" : p.gender === "M" ? "male" : str(p.gender);
      const who = `${age.deceased ? "Deceased" : `${str(age.age_years)}-year-old`} ${sex}`.trim();
      const md = [
        `**${name}**: ${who}, born ${str(p.birth_date)}.`,
        `**Active conditions (${conds.length})**`,
        conds.length ? conds.map((c) => `- ${str(c.description)} (since ${str(c.start_date)})`).join("\n") : "- none",
        `**Current medications (${meds.length})**`,
        meds.length ? meds.map((m) => `- ${str(m.description)} (since ${str(m.start_date)})`).join("\n") : "- none",
      ].join("\n\n");
      return { markdown: md, steps };
    }
  }
}
