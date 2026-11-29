import { getGenerativeModel, InferenceMode, InferenceSource, type GenerativeModel } from "firebase/ai";

/** Chrome's Prompt API availability values, plus "unsupported" when the API is absent. */
export type OnDeviceStatus = "unsupported" | "unavailable" | "downloadable" | "downloading" | "available";

interface LanguageModelApi {
  availability(options?: object): Promise<Exclude<OnDeviceStatus, "unsupported">>;
  create(options?: object): Promise<{ destroy(): void }>;
}

// Text only: asking for image input too makes availability stricter on some machines.
const CREATE_OPTIONS = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};

function languageModel(): LanguageModelApi | undefined {
  return (globalThis as unknown as { LanguageModel?: LanguageModelApi }).LanguageModel;
}

export async function checkOnDevice(): Promise<OnDeviceStatus> {
  const lm = languageModel();
  if (!lm?.availability) return "unsupported";
  try {
    return await lm.availability(CREATE_OPTIONS);
  } catch {
    return "unavailable";
  }
}

/** Starts Chrome's model download. Must be called from a click or key press. */
export async function downloadOnDevice(onProgress: (fraction: number) => void): Promise<void> {
  const lm = languageModel();
  if (!lm) throw new Error("This browser has no on-device model API.");
  const session = await lm.create({
    ...CREATE_OPTIONS,
    monitor(m: EventTarget) {
      m.addEventListener("downloadprogress", (e) => onProgress((e as ProgressEvent).loaded));
    },
  });
  session.destroy();
}

export type DetectedKind = "person" | "location" | "contact" | "id" | "date";
export interface Detected {
  text: string;
  kind: DetectedKind;
}

const DETECTION_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          kind: { type: "string", enum: ["person", "location", "contact", "id", "date"] },
        },
        required: ["text", "kind"],
      },
    },
  },
  required: ["items"],
};

// The on-device path ignores systemInstruction, so instructions go in the prompt.
function detectionPrompt(message: string): string {
  return [
    "You are a privacy filter. List every piece of personal information in the doctor's message below.",
    "Personal information means: names of people (patients, relatives, doctors), street addresses, cities or towns,",
    "phone numbers, email addresses, ID or record numbers, and specific calendar dates.",
    "Copy each item exactly as it is written in the message.",
    "Do NOT list diseases, medications, lab tests, procedures, ages, durations, or placeholders such as PATIENT_1.",
    'If there is nothing to list, return {"items": []}.',
    "",
    "Message:",
    '"""',
    message,
    '"""',
  ].join("\n");
}

let detector: GenerativeModel | null = null;

/**
 * Asks Gemini Nano for identifiers in `message`.
 *
 * ONLY_ON_DEVICE alone is not enough: when the browser has no LanguageModel
 * API at all, the SDK skips its on-device adapter and sends the request to the
 * cloud. So this checks availability itself first, and refuses to run if the
 * model isn't ready on this machine.
 */
export async function detectIdentifiers(message: string): Promise<Detected[]> {
  if ((await checkOnDevice()) !== "available") {
    throw new Error("On-device model is not available");
  }
  // Loaded here, not at the top, so Node test scripts can import this module.
  const { getFirebaseAI } = await import("../firebase.js");
  detector ??= getGenerativeModel(getFirebaseAI(), {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: CREATE_OPTIONS as never,
      promptOptions: { responseConstraint: DETECTION_SCHEMA },
    },
  });
  const result = await detector.generateContent(detectionPrompt(message));
  if (result.response.inferenceSource !== InferenceSource.ON_DEVICE) {
    throw new Error("Redaction did not run on-device");
  }
  const parsed = JSON.parse(result.response.text()) as { items?: Detected[] };
  return (parsed.items ?? []).filter(
    (d) => typeof d?.text === "string" && d.text.trim().length >= 2,
  );
}

// ─── Answering simple questions on this device ───────────────────────────

/** Gemini Nano with the availability guard: refuses to run unless the model is on this machine. */
async function onDeviceText(prompt: string, responseConstraint?: object): Promise<string> {
  if ((await checkOnDevice()) !== "available") {
    throw new Error("On-device model is not available");
  }
  const { getFirebaseAI } = await import("../firebase.js");
  const model = getGenerativeModel(getFirebaseAI(), {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: CREATE_OPTIONS as never,
      ...(responseConstraint ? { promptOptions: { responseConstraint } } : {}),
    },
  });
  const result = await model.generateContent(prompt);
  if (result.response.inferenceSource !== InferenceSource.ON_DEVICE) {
    throw new Error("Gemini Nano did not run on this device");
  }
  return result.response.text().trim();
}

const ROUTE_SCHEMA = {
  type: "object",
  properties: {
    route: { type: "string", enum: ["local", "cloud"] },
    section: { type: "string", enum: ["medications", "conditions", "lab", "vitals", "age", "overview", "none"] },
    test: { type: "string" },
    current_only: { type: "boolean" },
  },
  required: ["route", "section", "test", "current_only"],
};

function routePrompt(question: string): string {
  return [
    "You decide where a doctor's question about one patient gets answered.",
    "",
    'Answer "local" only if the question is answered by reading ONE of these sections of the patient\'s record and saying what is in it:',
    "- medications: the drugs the patient takes or has taken",
    "- conditions: the patient's diagnoses and problems",
    "- lab: the values of one lab test or measurement, or the recent lab results in general",
    "- vitals: all of the patient's vital signs together",
    "- age: how old the patient is",
    "- overview: a general summary of the patient",
    "",
    'Answer "cloud" if the question needs any of: advice, judgment or safety (should, safe, appropriate, why),',
    "comparing values or a change over time, more than one section, writing a document or letter,",
    "procedures, visits, adherence, or anything else not in the list.",
    "",
    'current_only: false if the question asks about past or all medications or conditions, otherwise true.',
    'test: for section "lab", the full name of the test (for example "thyroid stimulating hormone" for TSH), or "" for recent labs in general. Otherwise "".',
    'For "cloud", use section "none".',
    "",
    "Examples:",
    '"what is the patient prescribed at the moment?" -> {"route":"local","section":"medications","test":"","current_only":true}',
    '"show every medicine the patient was ever on, stopped ones too" -> {"route":"local","section":"medications","test":"","current_only":false}',
    '"show the patient\'s diagnoses" -> {"route":"local","section":"conditions","test":"","current_only":true}',
    '"most recent TSH for the patient" -> {"route":"local","section":"lab","test":"thyroid stimulating hormone","current_only":true}',
    '"is the patient\'s metformin dose too high?" -> {"route":"cloud","section":"none","test":"","current_only":true}',
    '"how has the patient\'s weight changed since 2020?" -> {"route":"cloud","section":"none","test":"","current_only":true}',
    '"prepare a discharge letter for the patient" -> {"route":"cloud","section":"none","test":"","current_only":true}',
    "",
    "Question:",
    '"""',
    question,
    '"""',
  ].join("\n");
}

/**
 * Gemini Nano decides whether one section of the record answers the question.
 * The question it gets has the patient's name replaced by "the patient".
 */
export async function routeOnDevice(question: string): Promise<Record<string, unknown>> {
  return JSON.parse(await onDeviceText(routePrompt(question), ROUTE_SCHEMA)) as Record<string, unknown>;
}
