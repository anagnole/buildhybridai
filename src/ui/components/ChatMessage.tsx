import React from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { PrivacyReport } from "./PrivacyReport.js";
import type { TurnReport } from "../lib/assistant/agent.js";
import type { LocalReport } from "../lib/useChat.js";

interface Props {
  role: "user" | "assistant";
  content: string;
  report?: TurnReport;
  local?: LocalReport;
  cloudReason?: string;
  toCloud?: boolean;
  error?: boolean;
  cancelled?: boolean;
  onAskCloud?: () => void;
  canAskCloud?: boolean;
}

/** An answer made on this device: what was read, why it stayed local, and a way to ask the cloud instead. */
function LocalPanel({ local, onAskCloud, canAskCloud }: { local: LocalReport; onAskCloud?: () => void; canAskCloud?: boolean }) {
  return (
    <details className="privacy-report local-report">
      <summary>
        <span className="privacy-shield">🛡</span>
        Answered on this device · nothing left this device
        <span className="privacy-summary-meta">
          Gemini Nano decided in {local.routeMs} ms
          {" · "}
          {local.steps.length} local lookup{local.steps.length === 1 ? "" : "s"}
        </span>
      </summary>
      <section className="privacy-nano">
        <h4>Why it stayed on this device</h4>
        <p className="privacy-quiet">{local.reason}. It read the question with the patient's name replaced by "the patient". No request was made to the cloud model.</p>
      </section>
      <section>
        <h4>Read from the record on this device</h4>
        <table className="privacy-table">
          <thead>
            <tr>
              <th>Tool</th>
              <th>Arguments</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {local.steps.map((s, i) => (
              <tr key={i}>
                <td><code>{s.tool}</code></td>
                <td><code>{JSON.stringify(s.args)}</code></td>
                <td>{s.ms} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section>
        <h4>Answer</h4>
        <p className="privacy-quiet">
          The answer is the record's data, read on this device. Gemini Nano only chose which part of the record to read;
          it doesn't write the answer, so it can't add anything that isn't in the record.
        </p>
      </section>
      {onAskCloud && (
        <section>
          <button type="button" className="ask-cloud-btn" onClick={onAskCloud} disabled={!canAskCloud}>
            Ask cloud Gemini instead
          </button>
          <span className="privacy-quiet"> Identifiers are removed first, as for any cloud question.</span>
        </section>
      )}
    </details>
  );
}

const DOC_PATTERN = /\[DOCUMENT:([^\]]+)\]/g;

function DocumentButton({ filename }: { filename: string }) {
  const displayName = filename.replace(/\.(md|txt|html|docx)$/, "").replace(/-/g, " ");

  const handleDownload = () => {
    // Request the .docx version
    const a = document.createElement("a");
    a.href = `/api/documents/${filename}`;
    a.download = filename.replace(/\.(md|txt)$/, ".docx");
    a.click();
  };

  return (
    <button className="doc-download-btn" onClick={handleDownload}>
      <span className="doc-download-icon">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
          <path d="M8 1v9m0 0L5 7m3 3l3-3M2 12v1.5A1.5 1.5 0 003.5 15h9a1.5 1.5 0 001.5-1.5V12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      </span>
      <span className="doc-download-label">{displayName}</span>
      <span className="doc-download-format">.docx</span>
    </button>
  );
}

export function ChatMessage({ role, content, report, local, cloudReason, toCloud, error, cancelled, onAskCloud, canAskCloud }: Props) {
  if (role === "user") {
    return (
      <div className={`chat-message user${cancelled ? " cancelled" : ""}`}>
        <div className="chat-message-label">{cancelled ? "You · not sent" : toCloud ? "You · asked cloud Gemini" : "You"}</div>
        <div className="chat-message-bubble">
          <p>{content}</p>
        </div>
      </div>
    );
  }

  // Split content by document markers
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const regex = new RegExp(DOC_PATTERN);

  while ((match = regex.exec(content)) !== null) {
    // Text before the marker
    if (match.index > lastIndex) {
      const text = content.slice(lastIndex, match.index);
      parts.push(
        <Markdown key={`md-${lastIndex}`} remarkPlugins={[remarkGfm]}>
          {text}
        </Markdown>
      );
    }
    // The document button
    parts.push(<DocumentButton key={`doc-${match.index}`} filename={match[1]} />);
    lastIndex = match.index + match[0].length;
  }

  // Remaining text after last marker
  if (lastIndex < content.length) {
    const text = content.slice(lastIndex);
    parts.push(
      <Markdown key={`md-${lastIndex}`} remarkPlugins={[remarkGfm]}>
        {text}
      </Markdown>
    );
  }

  return (
    <div className={`chat-message assistant${error ? " error" : ""}`}>
      <div className="chat-message-label">
        EHR Assistant{local && <span className="local-badge">On device</span>}
      </div>
      <div className="chat-message-bubble">
        {parts.length > 0 ? parts : (
          <Markdown remarkPlugins={[remarkGfm]}>{content}</Markdown>
        )}
      </div>
      {report && <PrivacyReport report={report} cloudReason={cloudReason} />}
      {local && <LocalPanel local={local} onAskCloud={onAskCloud} canAskCloud={canAskCloud} />}
      {error && onAskCloud && !local && (
        <button type="button" className="ask-cloud-btn" onClick={onAskCloud} disabled={!canAskCloud}>
          Ask cloud Gemini instead
        </button>
      )}
    </div>
  );
}
