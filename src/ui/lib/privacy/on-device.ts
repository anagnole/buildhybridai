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
