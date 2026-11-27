/**
 * The tool-calling loop, kept free of Firebase and Vite imports so it can be
 * tested with a fake chat. agent.ts wires it to real Gemini.
 */
import type { Content, GenerateContentResult, Part } from "firebase/ai";
import type { RedactionResult } from "../privacy/redact.js";
import type { DeidStats, PrivacySession } from "../privacy/session.js";

export const MAX_TOOL_ROUNDS = 12;
/** Waits before retrying a rate-limited or overloaded request, unless the server suggests one. */
export const RETRY_DELAYS_MS = [5_000, 15_000, 30_000];

/** The subset of the SDK's ChatSession the loop uses. */
export interface ChatLike {
  sendMessage(request: string | Part[]): Promise<GenerateContentResult>;
  getHistory(): Promise<Content[]>;
}

export interface LoopDeps {
  cloudModel: string;
  startChat(history?: Content[]): ChatLike;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  saveDocument(filename: string, content: string): Promise<string>;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** One tool call, as seen from both sides of the privacy boundary. */
export interface ToolStep {
  tool: string;
  /** Arguments as the cloud wrote them (placeholders). */
  argsFromCloud: unknown;
  /** What the cloud received back. */
  resultSent: unknown;
  stats: DeidStats;
  ms: number;
}

export interface TurnReport {
  cloudModel: string;
  redaction: RedactionResult;
  steps: ToolStep[];
  /** The cloud's answer before re-identification. */
  answerFromCloud: string;
}

export interface TurnCallbacks {
  onPhase?: (phase: string) => void;
  /** Real tool name and real arguments, for the graph view. */
  onToolCall?: (tool: string, realArgs: Record<string, unknown>) => void;
}

const LIMIT_MESSAGE =
  "Tool call limit reached for this question. Do not call any more tools; answer now with the data you already have.";

function asObject(v: unknown): object {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? v : { result: v };
}

const INVENTED_PLACEHOLDER = /\[?\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_\d+\b\]?/g;

export function finishDocumentText(text: string, blank: string, today = new Date()): string {
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  return text.replace(/\bTODAY_DATE\b/g, iso).replace(INVENTED_PLACEHOLDER, blank);
}

/** Longest wait worth retrying for; anything longer (a daily quota) fails right away. */
export const MAX_RETRY_WAIT_MS = 60_000;

/** 429 (quota) and 503 (overloaded) may be worth retrying; nothing else is. */
function retryableStatus(err: unknown): boolean {
  return /\[(429|503)\b/.test(String((err as Error)?.message ?? err));
}

/** A daily quota won't come back by waiting a minute. */
function isDailyQuota(err: unknown): boolean {
  return /PerDay|requests per day/i.test(String((err as Error)?.message ?? err));
}

/** Google's suggested wait: "retryDelay":"68190s", or "Please retry in 18h56m30.8s" / "23.4s". */
function suggestedDelayMs(err: unknown): number | null {
  const msg = String((err as Error)?.message ?? err);
  const field = /"retryDelay":\s*"([\d.]+)s"/.exec(msg);
  if (field) return Math.ceil(Number(field[1]) * 1000) + 500;
  const text = /retry in ((?:\d+h)?(?:\d+m)?(?:[\d.]+s)?)/i.exec(msg);
  if (!text?.[1]) return null;
  const part = (unit: string) => Number(new RegExp(`([\\d.]+)${unit}`).exec(text[1])?.[1] ?? 0);
  const secs = part("h") * 3600 + part("m") * 60 + part("s");
  return secs > 0 ? Math.ceil(secs * 1000) + 500 : null;
}

/** An error the doctor can act on, instead of the raw API response. */
export class QuotaError extends Error {
  constructor(public retryAfterMs: number | null, daily: boolean) {
    const when =
      retryAfterMs === null ? "later" : retryAfterMs >= 3_600_000
        ? `in about ${Math.round(retryAfterMs / 3_600_000)} h`
        : `in about ${Math.max(1, Math.round(retryAfterMs / 60_000))} min`;
    super(
      daily
        ? `The cloud model's daily quota is used up; it resets ${when}. On the free tier the limit is low; turning on billing for the Firebase project raises it.`
        : `The cloud model is rate-limiting requests. Try again ${when}.`,
    );
    this.name = "QuotaError";
  }
}

function textOf(result: GenerateContentResult): string {
  try {
    return result.response.text();
  } catch {
    return ""; // blocked or empty candidate
  }
}

/**
 * One conversation with cloud Gemini.
 *
 * Gemini requires every function call in the history to be followed by its
 * function response. A turn that fails part-way, or stops while calls are
 * still pending, would leave the history unanswerable and break every later
 * question. So each turn starts from a checkpoint of the history, and the
 * chat is rebuilt from that checkpoint if the turn doesn't finish cleanly.
 */
export class Conversation {
  private chat: ChatLike;

  constructor(private session: PrivacySession, private deps: LoopDeps) {
    this.chat = deps.startChat();
  }

  async ask(redaction: RedactionResult, cb: TurnCallbacks = {}): Promise<{ answer: string; report: TurnReport }> {
    const checkpoint = await this.chat.getHistory();
    const steps: ToolStep[] = [];
    const phaseCloud = `Asking ${this.deps.cloudModel}…`;

    try {
      cb.onPhase?.(phaseCloud);
      let result = await this.send(redaction.sent, cb, phaseCloud);

      for (let round = 0; result.response.functionCalls()?.length; round++) {
        const calls = result.response.functionCalls()!;
        const limitReached = round >= MAX_TOOL_ROUNDS;
        const responses: Part[] = [];
        for (const call of calls) {
          const response = limitReached ? { error: LIMIT_MESSAGE } : await this.runCall(call, steps, cb);
          responses.push({
            type: "functionResponse",
            functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name, response },
          });
        }
        cb.onPhase?.(phaseCloud);
        result = await this.send(responses, cb, phaseCloud);
        if (limitReached && result.response.functionCalls()?.length) {
          // Still asking for tools after being told to stop: drop this turn.
          this.chat = this.deps.startChat(checkpoint);
          const answerFromCloud = `I stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls without a final answer. Try a narrower question.`;
          return { answer: answerFromCloud, report: this.report(redaction, steps, answerFromCloud) };
        }
      }

      const answerFromCloud = textOf(result).trim() ? textOf(result) : "The model returned no answer.";
      return {
        answer: this.session.reidentifyText(answerFromCloud),
        report: this.report(redaction, steps, answerFromCloud),
      };
    } catch (err) {
      this.chat = this.deps.startChat(checkpoint);
      throw err;
    }
  }

  /**
   * sendMessage with retries on rate limits. Safe to repeat: the SDK only
   * adds a turn to the history when the request succeeds.
   */
  private async send(request: string | Part[], cb: TurnCallbacks, phase: string): Promise<GenerateContentResult> {
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.chat.sendMessage(request);
      } catch (err) {
        if (!retryableStatus(err)) throw err;
        const suggested = suggestedDelayMs(err);
        const daily = isDailyQuota(err);
        if (daily || (suggested !== null && suggested > MAX_RETRY_WAIT_MS) || attempt >= RETRY_DELAYS_MS.length) {
          throw /\[429\b/.test(String((err as Error)?.message)) ? new QuotaError(suggested, daily) : err;
        }
        const wait = suggested ?? RETRY_DELAYS_MS[attempt];
        cb.onPhase?.(`Rate limited by the cloud model, retrying in ${Math.round(wait / 1000)} s…`);
        await sleep(wait);
        cb.onPhase?.(phase);
      }
    }
  }

  /** Runs one tool call locally. Never throws: failures become an error response for the model. */
  private async runCall(
    call: { name: string; args: object },
    steps: ToolStep[],
    cb: TurnCallbacks,
  ): Promise<object> {
    const started = performance.now();
    let sent: unknown;
    let stats: DeidStats = { droppedFields: [], tokens: [], datesShifted: 0 };
    try {
      const realArgs = this.session.reidentifyArgs(call.args ?? {}) as Record<string, unknown>;
      cb.onPhase?.(`Running ${call.name}…`);
      let raw: unknown;
      if (call.name === "save_document") {
        raw = await this.saveDocument(realArgs);
      } else {
        cb.onToolCall?.(call.name, realArgs);
        raw = await this.deps.callTool(call.name, realArgs);
      }
      const patientId = typeof realArgs.patient_id === "string" ? realArgs.patient_id : undefined;
      ({ value: sent, stats } = this.session.deidentify(raw, patientId));
    } catch (err) {
      // Error text is local (network, parsing); send a generic message, not its content.
      console.error(`[assistant] ${call.name} failed`, err);
      sent = { error: `Tool ${call.name} failed on the hospital server.` };
    }
    steps.push({
      tool: call.name,
      argsFromCloud: call.args,
      resultSent: sent,
      stats,
      ms: Math.round(performance.now() - started),
    });
    return asObject(sent);
  }

  private async saveDocument(realArgs: Record<string, unknown>): Promise<unknown> {
    // reidentifyArgs already turned placeholders into names and dates back into real dates.
    const content = finishDocumentText(String(realArgs.content ?? ""), "[to complete]");
    const filename = finishDocumentText(String(realArgs.filename ?? "document"), "");
    if (!content.trim()) return { error: "content is empty" };
    const saved = await this.deps.saveDocument(filename, content);
    const ref = this.session.tokenFor("DOC", saved);
    return { saved: true, document_ref: ref, marker: `[DOCUMENT:${ref}]` };
  }

  private report(redaction: RedactionResult, steps: ToolStep[], answerFromCloud: string): TurnReport {
    return { cloudModel: this.deps.cloudModel, redaction, steps, answerFromCloud };
  }
}
