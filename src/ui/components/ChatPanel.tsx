import React, { useRef, useEffect, useState } from "react";
import { ChatMessage } from "./ChatMessage.js";
import { getNodeColor } from "../lib/colors.js";
import type { ChatMessage as ChatMessageType, OnDeviceState, PendingSend } from "../lib/useChat.js";
import { ConfirmSend } from "./ConfirmSend.js";
import { CLOUD_MODEL } from "../lib/firebase.js";
import { OnDeviceBadge } from "./OnDeviceBadge.js";

export interface ContextItem {
  id: string;
  type: string;
  label: string;
}

interface Props {
  messages: ChatMessageType[];
  status: string;
  phase: string | null;
  setupError: string | null;
  onDevice: OnDeviceState;
  pending: PendingSend | null;
  onConfirmPending: () => void;
  onCancelPending: () => void;
  contextItems: ContextItem[];
  suggestedContext: ContextItem | null;
  onSend: (content: string) => void;
  onAskCloud: (question: string) => void;
  onRemoveContext: (id: string) => void;
  onAddContext: (id: string) => void;
}

export function ChatPanel({ messages, status, phase, setupError, onDevice, pending, onConfirmPending, onCancelPending, contextItems, suggestedContext, onSend, onAskCloud, onRemoveContext, onAddContext }: Props) {
  const [input, setInput] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const canSend = status === "ready";

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, status]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || !canSend) return;

    let message = input.trim();
    if (contextItems.length > 0) {
      const contextStr = contextItems
        .map((c) => `[${c.type.replace(/^Concept/, "")}: ${c.label} (id: ${c.id})]`)
        .join(" ");
      message = `Context: ${contextStr}\n\n${message}`;
    }

    onSend(message);
    setInput("");
  };

  // All chips to show: added items + suggested (if not already added)
  const suggestedIsAdded = suggestedContext && contextItems.some((c) => c.id === suggestedContext.id);
  const hasChips = contextItems.length > 0 || (suggestedContext && !suggestedIsAdded);

  return (
    <div className="chat-panel">
      <div className="chat-header">
        <h2>Chat</h2>
        <div className="chat-header-controls">
          <OnDeviceBadge state={onDevice} />
          <span className="cloud-model-label" title="Cloud model, receives de-identified text only">
            ☁ {CLOUD_MODEL}
          </span>
        </div>
      </div>

      <div className="chat-messages">
        {status === "setup" && (
          <div className="chat-empty chat-setup">
            <strong>Firebase isn't configured yet.</strong>
            <span>Copy <code>.env.example</code> to <code>.env</code>, fill in your Firebase web app config, and restart.</span>
          </div>
        )}
        {status === "error" && (
          <div className="chat-empty chat-setup">
            <strong>Couldn't start the assistant.</strong>
            <span>{setupError}</span>
          </div>
        )}
        {messages.length === 0 && (status === "ready" || status === "connecting") && (
          <div className="chat-empty">
            Ask a question about the patient database. Identifiers are removed on this device before your question goes to the cloud, and every answer shows exactly what was sent.
          </div>
        )}
        {messages.map((msg) => (
          <ChatMessage
            key={msg.id}
            role={msg.role}
            content={msg.content}
            report={msg.report}
            local={msg.local}
            cloudReason={msg.cloudReason}
            toCloud={msg.toCloud}
            error={msg.error}
            cancelled={msg.cancelled}
            onAskCloud={msg.question ? () => onAskCloud(msg.question!) : undefined}
            canAskCloud={canSend}
          />
        ))}
        {status === "confirm" && pending && (
          <ConfirmSend pending={pending} onConfirm={onConfirmPending} onCancel={onCancelPending} />
        )}
        {status === "thinking" && (
          <div className="chat-thinking">{phase ?? "Working…"}</div>
        )}
        <div ref={messagesEndRef} />
      </div>

      <form className="chat-input" onSubmit={handleSubmit}>
        <div className="chat-input-area">
          {hasChips && (
            <div className="context-chips">
              {/* Added context items — show × to remove */}
              {contextItems.map((item) => (
                <span key={item.id} className="context-chip context-chip-added">
                  <span
                    className="context-chip-dot"
                    style={{ backgroundColor: getNodeColor(item.type) }}
                  />
                  <span className="context-chip-label">
                    {item.label.length > 40 ? item.label.slice(0, 37) + "..." : item.label}
                  </span>
                  <button
                    type="button"
                    className="context-chip-btn"
                    onClick={() => onRemoveContext(item.id)}
                  >
                    &times;
                  </button>
                </span>
              ))}

              {/* Suggested context — show + to add */}
              {suggestedContext && !suggestedIsAdded && (
                <span className="context-chip context-chip-suggested">
                  <span
                    className="context-chip-dot"
                    style={{ backgroundColor: getNodeColor(suggestedContext.type) }}
                  />
                  <span className="context-chip-label">
                    {suggestedContext.label.length > 40
                      ? suggestedContext.label.slice(0, 37) + "..."
                      : suggestedContext.label}
                  </span>
                  <button
                    type="button"
                    className="context-chip-btn"
                    onClick={() => onAddContext(suggestedContext.id)}
                  >
                    +
                  </button>
                </span>
              )}
            </div>
          )}
          <input
            type="text"
            placeholder={contextItems.length > 0 ? "Ask about the selected context..." : "Type a message..."}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={!canSend}
          />
        </div>
        <button
          type="submit"
          disabled={!input.trim() || !canSend}
        >
          Send
        </button>
      </form>
    </div>
  );
}
