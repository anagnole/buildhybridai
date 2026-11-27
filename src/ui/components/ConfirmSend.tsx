import React from "react";
import type { PendingSend } from "../lib/useChat.js";

interface Props {
  pending: PendingSend;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Shown when Gemini Nano couldn't check the question, so only local rules ran. */
export function ConfirmSend({ pending, onConfirm, onCancel }: Props) {
  const { redaction } = pending;
  return (
    <div className="confirm-send" role="alertdialog" aria-labelledby="confirm-send-title">
      <div id="confirm-send-title" className="confirm-send-title">
        Check before sending: on-device AI didn't run
      </div>
      <p>
        Gemini Nano couldn't check this question{redaction.note ? ` (${redaction.note})` : ""}. Local rules removed
        known patient names, towns, IDs and contact details, and turned dates into exact shifted dates, but other
        names or places you typed may still be in it. This is exactly what will be sent to the cloud:
      </p>
      <pre className="privacy-json">{redaction.sent}</pre>
      {redaction.replacements.length > 0 && (
        <p className="confirm-send-meta">
          Removed: {redaction.replacements.map((r) => `${r.original} → ${r.token}`).join(", ")}
        </p>
      )}
      <div className="confirm-send-actions">
        <button type="button" className="confirm-send-primary" onClick={onConfirm} autoFocus>
          Send this
        </button>
        <button type="button" onClick={onCancel}>
          Don't send
        </button>
      </div>
    </div>
  );
}
