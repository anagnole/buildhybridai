import React from "react";
import type { TurnReport } from "../lib/assistant/agent.js";
import type { NanoFinding } from "../lib/privacy/redact.js";

const MAX_JSON_CHARS = 4000;

function Json({ value }: { value: unknown }) {
  let text = JSON.stringify(value, null, 2) ?? "";
  if (text.length > MAX_JSON_CHARS) text = text.slice(0, MAX_JSON_CHARS) + `\n… (${text.length - MAX_JSON_CHARS} more characters)`;
  return <pre className="privacy-json">{text}</pre>;
}

const FOUND_BY = { rules: "rules", "on-device": "Gemini Nano", both: "Gemini Nano + rules" } as const;

function outcomeText(f: NanoFinding): React.ReactNode {
  switch (f.outcome) {
    case "replaced": return <>replaced with <code>{f.token}</code></>;
    case "also-rules": return <>the rules caught it too (<code>{f.token}</code>)</>;
    case "date": return "date: shifted by the rules instead";
    case "role": return "kept: a role, not a name";
    case "number": return "kept: a number, not an identifier";
    case "clinical": return "kept: a medical term";
    case "not-identifier":
      return f.kind === "person" || f.kind === "location" ? "kept: no name in it" : `kept: doesn't look like a real ${f.kind}`;
    case "covered": return "already removed as part of a longer match";
  }
}

/** What Gemini Nano read and found. Nothing in this section left the device. */
function NanoSection({ findings, ms, question }: { findings: NanoFinding[]; ms?: number; question: string }) {
  return (
    <section className="privacy-nano">
      <h4>
        Gemini Nano checked your question on this device {ms !== undefined && <span className="privacy-ms">{ms} ms</span>}
      </h4>
      <pre className="privacy-json">{question}</pre>
      {findings.length === 0 ? (
        <p className="privacy-quiet">It found no names, places, contacts, IDs or dates.</p>
      ) : (
        <table className="privacy-table">
          <thead>
            <tr>
              <th>Nano found</th>
              <th>Kind</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {findings.map((f, i) => (
              <tr key={i}>
                <td>{f.text}</td>
                <td>{f.kind}</td>
                <td>{outcomeText(f)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Shows exactly what this turn sent to the cloud, next to what stayed local. */
export function PrivacyReport({ report, cloudReason }: { report: TurnReport; cloudReason?: string }) {
  const { redaction, steps } = report;
  const onDevice = redaction.method === "on-device";

  return (
    <details className="privacy-report">
      <summary>
        <span className="privacy-shield">🛡</span>
        What left this device
        <span className="privacy-summary-meta">
          {redaction.replacements.length} identifier{redaction.replacements.length === 1 ? "" : "s"} removed
          {" · "}
          {onDevice ? `Gemini Nano ${redaction.onDeviceMs} ms` : "rules only"}
          {steps.length > 0 && ` · ${steps.length} tool result${steps.length === 1 ? "" : "s"} de-identified`}
        </span>
      </summary>

      {cloudReason && (
        <section>
          <h4>Why this went to the cloud</h4>
          <p className="privacy-quiet">Not a simple local lookup: {cloudReason}.</p>
        </section>
      )}

      {onDevice && redaction.nanoFindings && (
        <NanoSection findings={redaction.nanoFindings} ms={redaction.onDeviceMs} question={redaction.original} />
      )}

      <section>
        <h4>Your question, as sent to {report.cloudModel}</h4>
        <pre className="privacy-json">{redaction.sent}</pre>
        {!onDevice && redaction.note && (
          <p className="privacy-note">On-device pass skipped: {redaction.note}. Local rules still ran.</p>
        )}
        {redaction.replacements.length > 0 && (
          <table className="privacy-table">
            <thead>
              <tr>
                <th>Stayed on device</th>
                <th>Sent instead</th>
                <th>Found by</th>
              </tr>
            </thead>
            <tbody>
              {redaction.replacements.map((r, i) => (
                <tr key={i}>
                  <td>{r.original}</td>
                  <td><code>{r.token}</code></td>
                  <td>{FOUND_BY[r.source]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {steps.map((step, i) => (
        <section key={i}>
          <h4>
            Tool <code>{step.tool}</code> <span className="privacy-ms">{step.ms} ms</span>
          </h4>
          <div className="privacy-sub">Cloud asked for</div>
          <Json value={step.argsFromCloud} />
          <div className="privacy-sub">
            Cloud received
            {step.stats.droppedFields.length > 0 && <> · removed: {step.stats.droppedFields.join(", ")}</>}
            {step.stats.datesShifted > 0 && <> · {step.stats.datesShifted} dates shifted</>}
          </div>
          <Json value={step.resultSent} />
        </section>
      ))}

      <section>
        <h4>Answer as the cloud wrote it</h4>
        <pre className="privacy-json">{report.answerFromCloud}</pre>
      </section>
    </details>
  );
}
