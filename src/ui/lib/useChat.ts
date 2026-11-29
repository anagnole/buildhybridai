import { useState, useEffect, useRef, useCallback } from "react";
import { firebaseConfigured } from "./firebase.js";
import { callTool, fetchClinicalVocabulary, fetchPatientDirectory, fetchToolDeclarations } from "./api.js";
import { Assistant, type TurnReport } from "./assistant/agent.js";
import { PrivacySession } from "./privacy/session.js";
import type { RedactionResult } from "./privacy/redact.js";
import { checkOnDevice, downloadOnDevice, routeOnDevice, type OnDeviceStatus } from "./privacy/on-device.js";
import { answerLocally, findSinglePatient, NotLocal, routeFromDecision, type LocalRoute, type LocalStep } from "./assistant/local.js";

/** How a question answered on this device was handled. Nothing in it left the device. */
export interface LocalReport {
  reason: string;
  /** How long Gemini Nano took to decide. */
  routeMs: number;
  steps: LocalStep[];
}

/** Nano can take a minute to load after Chrome starts; past that, give up on it for this question. */
const NANO_TIMEOUT_MS = 90_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms))]);
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  report?: TurnReport;
  /** Set when the question was answered on this device. */
  local?: LocalReport;
  /** Why the router sent this question to the cloud. */
  cloudReason?: string;
  /** The question this answer is for, so it can be re-asked in the cloud. */
  question?: string;
  error?: boolean;
  /** A question the doctor chose not to send. */
  cancelled?: boolean;
  /** A question re-asked in the cloud from a local answer. */
  toCloud?: boolean;
}

export type Status = "connecting" | "setup" | "ready" | "thinking" | "confirm" | "error";

interface ToolEvent {
  tool: string;
  input: Record<string, unknown>;
}

export interface OnDeviceState {
  status: OnDeviceStatus | "checking";
  progress?: number;
  /** Why the last download attempt failed, if it did. */
  error?: string;
  download: () => void;
}

/** A redacted question waiting for the doctor's OK because Nano couldn't run. */
export interface PendingSend {
  messageId: string;
  redaction: RedactionResult;
  cloudReason?: string;
}

interface UseChatReturn {
  messages: ChatMessage[];
  status: Status;
  phase: string | null;
  setupError: string | null;
  /** Returns false (and does nothing) unless the assistant is ready for a new question. */
  send: (content: string) => boolean;
  /** Re-asks a question that was answered on this device, through the cloud. */
  askCloud: (question: string) => boolean;
  pending: PendingSend | null;
  confirmPending: () => void;
  cancelPending: () => void;
  toolEvents: ToolEvent[];
  onDevice: OnDeviceState;
}

function friendlyError(err: Error): string {
  const message = String(err?.message ?? err);
  if (/app check/i.test(message)) {
    return "The cloud model refused this browser because App Check couldn't verify it. In development, register the debug token from .env in the Firebase console (App Check > Apps > Manage debug tokens), then reload.";
  }
  return `Something went wrong: ${message.replace(/https?:\/\/\S+?(?=:\s|\s|$)/g, "the cloud service")}`;
}

export function useChat(): UseChatReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<Status>(firebaseConfigured ? "connecting" : "setup");
  const [phase, setPhase] = useState<string | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [toolEvents, setToolEvents] = useState<ToolEvent[]>([]);
  const [pending, setPending] = useState<PendingSend | null>(null);
  const [onDeviceStatus, setOnDeviceStatus] = useState<OnDeviceState["status"]>("checking");
  const [progress, setProgress] = useState<number | undefined>();
  const [downloadError, setDownloadError] = useState<string | undefined>();
  const assistantRef = useRef<Assistant | null>(null);
  const sessionRef = useRef<PrivacySession | null>(null);
  // Read synchronously by send(), so two quick calls can't both start a turn.
  const statusRef = useRef<Status>(status);
  const setStatusNow = useCallback((s: Status) => {
    statusRef.current = s;
    setStatus(s);
  }, []);
  const msgIdRef = useRef(0);

  const refreshOnDevice = useCallback(() => {
    checkOnDevice().then(setOnDeviceStatus);
  }, []);

  useEffect(() => {
    refreshOnDevice();
    if (!firebaseConfigured) return;
    let cancelled = false;
    Promise.all([fetchPatientDirectory(), fetchToolDeclarations(), fetchClinicalVocabulary()])
      .then(([directory, tools, vocabulary]) => {
        if (cancelled) return;
        const session = new PrivacySession(directory, undefined, vocabulary);
        sessionRef.current = session;
        assistantRef.current = new Assistant(session, tools);
        setStatusNow("ready");
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setSetupError(err.message);
        setStatusNow("error");
      });
    return () => {
      cancelled = true;
    };
  }, [refreshOnDevice]);

  const download = useCallback(() => {
    setOnDeviceStatus("downloading");
    setProgress(0);
    setDownloadError(undefined);
    downloadOnDevice(setProgress)
      .catch((err: Error) => {
        console.warn("[on-device] download failed", err);
        setDownloadError(err.message || "Chrome refused to download the model");
      })
      .finally(refreshOnDevice);
  }, [refreshOnDevice]);

  const nextId = () => `msg-${++msgIdRef.current}`;

  const finish = useCallback(() => {
    setPhase(null);
    setStatusNow("ready");
    refreshOnDevice();
  }, [refreshOnDevice]);

  const deliver = useCallback(
    (redaction: RedactionResult, cloudReason?: string) => {
      const assistant = assistantRef.current;
      if (!assistant) return;
      setStatusNow("thinking");
      assistant
        .send(redaction, {
          onPhase: setPhase,
          onToolCall: (tool, input) => setToolEvents((prev) => [...prev, { tool, input }]),
        })
        .then(({ answer, report }) => {
          setMessages((prev) => [...prev, { id: nextId(), role: "assistant", content: answer, report, cloudReason }]);
        })
        .catch((err: Error) => {
          console.error("[chat]", err);
          setMessages((prev) => [
            ...prev,
            { id: nextId(), role: "assistant", content: friendlyError(err), error: true },
          ]);
        })
        .finally(finish);
    },
    [finish],
  );

  /**
   * Answers from the local record with Gemini Nano. Nothing is sent to the
   * cloud. Resolves false if the local path can't serve it after all.
   */
  const answerHere = useCallback(
    async (question: string, route: LocalRoute, routeMs: number): Promise<boolean> => {
      setPhase(`Reading the ${route.section} on this device…`);
      let answer;
      try {
        answer = await answerLocally(route, {
          callTool: (name, args) => callTool(name, args),
          onToolCall: (tool, input) => setToolEvents((prev) => [...prev, { tool, input }]),
        });
      } catch (err) {
        if (err instanceof NotLocal) return false;
        throw err;
      }
      const local: LocalReport = { reason: route.reason, routeMs, steps: answer.steps };
      setMessages((prev) => [...prev, { id: nextId(), role: "assistant", content: answer.markdown, local, question }]);
      return true;
    },
    [],
  );

  const viaCloud = useCallback(
    (assistant: Assistant, messageId: string, content: string, cloudReason: string) => {
      setPhase("Removing identifiers on this device…");
      assistant
        .redact(content)
        .then((redaction) => {
          if (redaction.method === "on-device") {
            deliver(redaction, cloudReason);
          } else {
            setPhase(null);
            setPending({ messageId, redaction, cloudReason });
            setStatusNow("confirm");
          }
        })
        .catch((err: Error) => {
          // Redaction failed outright: nothing was sent.
          console.error("[chat] redaction failed", err);
          setMessages((prev) => [
            ...prev,
            { id: nextId(), role: "assistant", content: `Not sent: identifiers couldn't be removed (${err.message}).`, error: true },
          ]);
          finish();
        });
    },
    [deliver, finish],
  );

  const send = useCallback(
    (content: string): boolean => {
      const assistant = assistantRef.current;
      const session = sessionRef.current;
      if (!assistant || !session || statusRef.current !== "ready") return false;
      const messageId = nextId();
      setMessages((prev) => [...prev, { id: messageId, role: "user", content }]);
      setToolEvents([]);
      setStatusNow("thinking");

      (async () => {
        // Rule: whose record would be read must not be a model's guess.
        const match = findSinglePatient(content, session);
        if (match.kind === "cloud") return viaCloud(assistant, messageId, content, match.reason);
        if ((await checkOnDevice()) !== "available") {
          return viaCloud(assistant, messageId, content, "Gemini Nano isn't available to decide");
        }
        // Gemini Nano decides whether one section of the record answers it.
        setPhase("Gemini Nano is reading your question on this device…");
        const started = performance.now();
        let route;
        try {
          route = routeFromDecision(match, await withTimeout(routeOnDevice(match.plainQuestion), NANO_TIMEOUT_MS));
        } catch (err) {
          console.warn("[local] Nano routing failed", err);
          return viaCloud(assistant, messageId, content, `Gemini Nano couldn't decide (${(err as Error).message})`);
        }
        const routeMs = Math.round(performance.now() - started);
        if (route.kind === "cloud") return viaCloud(assistant, messageId, content, route.reason);
        try {
          if (await answerHere(content, route, routeMs)) return finish();
        } catch (err) {
          console.error("[local]", err);
          setMessages((prev) => [
            ...prev,
            { id: nextId(), role: "assistant", content: `Couldn't read the record on this device: ${(err as Error).message}`, error: true, question: content },
          ]);
          return finish();
        }
        viaCloud(assistant, messageId, content, `${route.reason}, but the record has no such data`);
      })();
      return true;
    },
    [answerHere, viaCloud, finish],
  );

  const askCloud = useCallback(
    (question: string): boolean => {
      const assistant = assistantRef.current;
      if (!assistant || statusRef.current !== "ready") return false;
      const messageId = nextId();
      setMessages((prev) => [...prev, { id: messageId, role: "user", content: question, toCloud: true }]);
      setToolEvents([]);
      setStatusNow("thinking");
      viaCloud(assistant, messageId, question, "you asked for cloud Gemini");
      return true;
    },
    [viaCloud],
  );

  const confirmPending = useCallback(() => {
    if (!pending || statusRef.current !== "confirm") return; // ignore double clicks
    setPending(null);
    deliver(pending.redaction, pending.cloudReason);
  }, [pending, deliver]);

  const cancelPending = useCallback(() => {
    if (!pending || statusRef.current !== "confirm") return;
    setMessages((prev) => prev.map((m) => (m.id === pending.messageId ? { ...m, cancelled: true } : m)));
    setPending(null);
    finish();
  }, [pending, finish]);

  return {
    messages,
    status,
    phase,
    setupError,
    send,
    askCloud,
    pending,
    confirmPending,
    cancelPending,
    toolEvents,
    onDevice: { status: onDeviceStatus, progress, error: downloadError, download },
  };
}
