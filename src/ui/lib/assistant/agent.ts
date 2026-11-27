import {
  getGenerativeModel,
  InferenceMode,
  SchemaType,
  type FunctionDeclaration,
} from "firebase/ai";
import { getFirebaseAI, CLOUD_MODEL } from "../firebase.js";
import { callTool, saveDocument, type ToolDeclaration } from "../api.js";
import { redactQuestion, type RedactionResult } from "../privacy/redact.js";
import type { PrivacySession } from "../privacy/session.js";
import { Conversation, type TurnCallbacks, type TurnReport } from "./loop.js";
import SYSTEM_PROMPT from "./system-prompt.md?raw";

export type { TurnReport, ToolStep } from "./loop.js";

const SAVE_DOCUMENT: FunctionDeclaration = {
  name: "save_document",
  description:
    "Save a finished clinical document (markdown) so the doctor can download it as .docx. Use placeholders for all names and identifiers; the device fills in real values before saving. Write TODAY_DATE wherever the document needs today's date. Use only placeholders you have received; leave details you don't have as bracketed blanks such as [Clinician name]. Returns a document_ref to cite as [DOCUMENT:<document_ref>].",
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      filename: { type: SchemaType.STRING, description: "Short descriptive name, e.g. 'soap-note-PATIENT_1'" },
      content: { type: SchemaType.STRING, description: "The complete document in markdown" },
    },
    required: ["filename", "content"],
  },
};

/**
 * Cloud Gemini (ONLY_IN_CLOUD) plans and calls tools; the tools run on the
 * hospital-side server; every result is de-identified on this device first.
 * Redaction and sending are separate steps so the UI can ask the doctor to
 * confirm when the on-device model couldn't run.
 */
export class Assistant {
  private conversation: Conversation;

  constructor(private session: PrivacySession, tools: ToolDeclaration[]) {
    const model = getGenerativeModel(getFirebaseAI(), {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: CLOUD_MODEL,
        systemInstruction: SYSTEM_PROMPT,
        tools: [{ functionDeclarations: [...(tools as unknown as FunctionDeclaration[]), SAVE_DOCUMENT] }],
      },
    });
    this.conversation = new Conversation(session, {
      cloudModel: CLOUD_MODEL,
      startChat: (history) => model.startChat(history ? { history } : undefined),
      callTool,
      saveDocument,
    });
  }

  redact(question: string): Promise<RedactionResult> {
    return redactQuestion(question, this.session);
  }

  send(redaction: RedactionResult, cb?: TurnCallbacks): Promise<{ answer: string; report: TurnReport }> {
    return this.conversation.ask(redaction, cb);
  }
}
