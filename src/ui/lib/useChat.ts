import { useState, useEffect, useRef, useCallback } from "react";
import { firebaseConfigured } from "./firebase.js";
import { fetchClinicalVocabulary, fetchPatientDirectory, fetchToolDeclarations } from "./api.js";
import { Assistant, type TurnReport } from "./assistant/agent.js";
import { PrivacySession } from "./privacy/session.js";
import type { RedactionResult } from "./privacy/redact.js";
import { checkOnDevice, downloadOnDevice, type OnDeviceStatus } from "./privacy/on-device.js";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  report?: TurnReport;
  error?: boolean;
  /** A question the doctor chose not to send. */
  cancelled?: boolean;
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
}

interface UseChatReturn {
  messages: ChatMessage[];
  status: Status;
  phase: string | null;
  setupError: string | null;
  /** Returns false (and does nothing) unless the assistant is ready for a new question. */
  send: (content: string) => boolean;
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
        assistantRef.current = new Assistant(new PrivacySession(directory, undefined, vocabulary), tools);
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
    (redaction: RedactionResult) => {
      const assistant = assistantRef.current;
      if (!assistant) return;
      setStatusNow("thinking");
      assistant
        .send(redaction, {
          onPhase: setPhase,
          onToolCall: (tool, input) => setToolEvents((prev) => [...prev, { tool, input }]),
        })
        .then(({ answer, report }) => {
          setMessages((prev) => [...prev, { id: nextId(), role: "assistant", content: answer, report }]);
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

  const send = useCallback(
    (content: string): boolean => {
      const assistant = assistantRef.current;
      if (!assistant || statusRef.current !== "ready") return false;
      const messageId = nextId();
      setMessages((prev) => [...prev, { id: messageId, role: "user", content }]);
      setToolEvents([]);
      setStatusNow("thinking");
      setPhase("Removing identifiers on this device…");

      assistant
        .redact(content)
        .then((redaction) => {
          if (redaction.method === "on-device") {
            deliver(redaction);
          } else {
            setPhase(null);
            setPending({ messageId, redaction });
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
      return true;
    },
    [deliver, finish],
  );

  const confirmPending = useCallback(() => {
    if (!pending || statusRef.current !== "confirm") return; // ignore double clicks
    setPending(null);
    deliver(pending.redaction);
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
    pending,
    confirmPending,
    cancelPending,
    toolEvents,
    onDevice: { status: onDeviceStatus, progress, error: downloadError, download },
  };
}
