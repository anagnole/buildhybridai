import { detectIdentifiers, type Detected, type DetectedKind } from "./on-device.js";
import type { EntityKind, PrivacySession, Replacement } from "./session.js";
import { rewriteQuestionDates } from "./dates.js";

/** What the app did with one item Gemini Nano reported. */
export type NanoOutcome =
  | "replaced" // Nano found it and the rules didn't: replaced with a placeholder
  | "also-rules" // the rules removed it too
  | "date" // a YYYY-MM-DD date: the rules shift it instead
  | "role" // a role word such as "patients" or "his mother", not an identifier
  | "number" // a short number: a lab value or count, not an identifier
  | "clinical" // a medical term ("diabetes"), not a name or place
  | "not-identifier" // doesn't have the shape of its kind (a "contact" with no @ or phone number)
  | "covered"; // nothing left to replace: inside a longer match, or not in the text as written

export interface NanoFinding {
  text: string;
  kind: DetectedKind;
  outcome: NanoOutcome;
  token?: string;
}

export interface RedactionResult {
  /** Exactly what is sent to the cloud. */
  sent: string;
  replacements: Replacement[];
  method: "on-device" | "rules";
  onDeviceMs?: number;
  /** The doctor's words as typed. Stays on this device. */
  original: string;
  /** Everything Gemini Nano reported, and what came of it. Stays on this device. */
  nanoFindings?: NanoFinding[];
  /** Why the on-device pass didn't run, when it didn't. */
  note?: string;
}

const KIND_MAP: Record<Exclude<DetectedKind, "person">, EntityKind> = {
  location: "LOCATION",
  contact: "CONTACT",
  id: "ID",
  date: "DATE",
};

/** Nano's context window is small, so long messages are checked in pieces. */
export const CHUNK_CHARS = 2000;

const HAS_ISO_DATE = /\d{4}-\d{2}-\d{2}/;
/**
 * Words Gemini Nano sometimes labels "person" that describe a role, not who
 * someone is ("How many patients…"). Replacing them would garble the question
 * and reveal nothing. Real names, even typed in lower case, are still replaced.
 */
const ROLE_WORDS = new Set(
  ("patient patients pt doctor doctors dr physician physicians clinician clinicians provider providers nurse nurses " +
   "staff caregiver caregivers mother father mom dad son sons daughter daughters child children kid kids baby " +
   "wife husband spouse partner parent parents sibling siblings brother sister grandmother grandfather family " +
   "relative relatives guardian people person persons someone anyone everyone he she him her his hers they them " +
   "user users adult adults male female men women man woman boy girl " +
   "the a an my our your their this that").split(" "),
);
/**
 * Words that are never part of a name: question and function words, titles,
 * roles. "Will" and "May" are left out because they are also first names.
 */
const NOT_NAME_WORDS = new Set([
  ...ROLE_WORDS,
  ...("how many much what which who whom whose when where why is are was were be been being have has had " +
      "do does did can could would should might must shall and or but nor if then than so of in on at to for " +
      "from with without about after before since until by as into onto over under between during per via " +
      "these those it its i you we us me mine yours theirs not no yes any all some each every both either " +
      "neither other another more most less least few average mean median total number count list show tell " +
      "give find get got see saw seen visit visited visits called call calls says said say reach reached " +
      "still also please there here up down out off again ever never last next first recent recently " +
      "currently current today yesterday tomorrow ago now just only even mr mrs ms miss mx dr prof sir madam " +
      "street st road rd avenue ave").split(" "),
]);
// Street words stay out of names but are kept inside a place: see placeRuns.
const STREET_WORDS = new Set("street st road rd avenue ave".split(" "));

/** Common clinical abbreviations Nano may mistake for names; the database spells most terms out. */
const CLINICAL_ABBREVIATIONS = new Set(
  ("bmi hba1c a1c ldl hdl bp egfr gfr inr cbc bmp cmp tsh psa uti copd chf ckd cad gerd adhd afib dvt pe mi " +
   "mri ct ecg ekg eeg icu er ed").split(" "),
);
const MONTH = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?![a-z])/i;

const M = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
/**
 * A calendar date inside a wider span: "March 3rd", "3 March 2021", "Mar 2019",
 * "3/14", "14.03.2021" (dots need a year, so a lab value like 5.7 is safe). A year on its own is left alone: it doesn't identify
 * anyone (HIPAA's Safe Harbor rule allows years).
 */
const DATE_PART = new RegExp(
  `\\b(?:${M}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${M}(?:,?\\s+\\d{4})?` +
    `|${M}\\s+\\d{4}|\\d{1,2}\/\\d{1,2}(?:\/\\d{2,4})?|\\d{1,2}\\.\\d{1,2}\\.\\d{2,4}|\\d{1,2}-\\d{1,2}-\\d{2,4})(?![\\p{L}\\p{N}])`,
  "giu",
);

type WordReason = "token" | "role" | "clinical" | "common";

/** Why a word can't be part of a name or place, or null if it can. */
function notNameReason(word: string, session: PrivacySession, place: boolean): WordReason | null {
  const core = word.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, "");
  const lower = core.toLowerCase().replace(/['’]s$/, "");
  if (!core || HAS_TOKEN.test(core)) return "token";
  if (!/\p{L}/u.test(core) || /\p{L}\d+\p{L}/u.test(core)) return "common"; // numbers, "HbA1c"
  if (ROLE_WORDS.has(lower)) return "role";
  if (place && STREET_WORDS.has(lower)) return null;
  if (NOT_NAME_WORDS.has(lower)) return "common";
  if (CLINICAL_ABBREVIATIONS.has(lower.replace(/[^a-z0-9]/g, "")) || session.isClinicalTerm(lower)) return "clinical";
  return null;
}

/**
 * Nano sometimes returns more than the name: "his mother Maria", "Dr. Lindgren",
 * or even a whole clause ("How many patients have diabetes"). Keep only the
 * runs of words that could be a name (or a place), so the question around them
 * is left alone. Returns those runs, and why the other words were dropped.
 */
function nameRuns(surface: string, session: PrivacySession, place: boolean): { runs: string[]; reasons: Set<WordReason> } {
  const runs: string[] = [];
  const reasons = new Set<WordReason>();
  let run: string[] = [];
  const flush = () => {
    if (run.length) {
      const text = run.join(" ").replace(/^[^\p{L}\p{N}]+/u, "").replace(/(?:['’]s)?[^\p{L}\p{N}]*$/u, "");
      if (text.length >= 2) runs.push(text);
    }
    run = [];
  };
  for (const word of surface.split(/\s+/).filter(Boolean)) {
    const reason = notNameReason(word, session, place);
    if (reason) {
      reasons.add(reason);
      flush();
    } else {
      run.push(word);
      // A comma or full stop ends a name ("Maria, Linda"), except after an initial ("J. Smith").
      if (/[,;:!?]$|(?<!\b\p{L})\.$/u.test(word)) flush();
    }
  }
  flush();
  return { runs, reasons };
}

/** Whether a contact, ID or date has the shape its kind needs. */
function hasShapeOf(kind: DetectedKind, surface: string): boolean {
  const words = surface.split(/\s+/).length;
  switch (kind) {
    case "contact":
      return words <= 6 && (surface.includes("@") || (surface.match(/\d/g)?.length ?? 0) >= 7 || /^(https?:\/\/|www\.)/i.test(surface));
    case "id":
      return words <= 3 && (surface.match(/\d/g)?.length ?? 0) >= 3; // "HbA1c" is not an ID
    case "date":
      return words <= 6 && (MONTH.test(surface) || /\d{1,4}[/.-]\d{1,2}/.test(surface) ||
        /\b\d{1,2}(st|nd|rd|th)\b/i.test(surface) || /\b(1[89]|20)\d{2}\b/.test(surface));
    default:
      return true;
  }
}

const HAS_TOKEN = /\b[A-Z]+_\d+\b/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Split on paragraph, then line, then word boundaries so no piece exceeds `max`. */
export function chunkText(text: string, max = CHUNK_CHARS): string[] {
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let current = "";
  for (const piece of text.split(/(?<=\n)/)) {
    if (piece.length > max) {
      for (const word of piece.split(/(?<=\s)/)) {
        if (current.length + word.length > max && current) {
          chunks.push(current);
          current = "";
        }
        // A single run of > max characters with no whitespace: hard split.
        for (let i = 0; i < word.length; i += max) {
          const part = word.slice(i, i + max);
          if (current.length + part.length > max && current) {
            chunks.push(current);
            current = "";
          }
          current += part;
        }
      }
    } else {
      if (current.length + piece.length > max && current) {
        chunks.push(current);
        current = "";
      }
      current += piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Merge what Nano found in the doctor's original words into the text the rules
 * produced. Each candidate is run through the same rules (same session, so the
 * same placeholders and date shift): a name the rules already replaced becomes
 * its placeholder and is skipped; anything else still in the text is replaced.
 */
export function applyDetections(
  sent: string,
  detected: Detected[],
  session: PrivacySession,
  replacements: Replacement[],
  findings: NanoFinding[] = [],
): string {
  const seen = new Set<string>();
  // Longest first, so "Mark Jones" is replaced before "Mark".
  const items = [...detected]
    .filter((d) => !seen.has(d.kind + "\0" + d.text.trim()) && seen.add(d.kind + "\0" + d.text.trim()))
    .sort((a, b) => b.text.trim().length - a.text.trim().length);

  const replaceAll = (surface: string, token: string): boolean => {
    const next = sent.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(surface)}(?![\\p{L}\\p{N}_])`, "gu"), token);
    if (next === sent) return false;
    sent = next;
    return true;
  };

  for (const item of items) {
    const text = item.text.trim();
    const results: { outcome: NanoOutcome; token?: string }[] = [];
    const add = (outcome: NanoOutcome, token?: string) => results.push({ outcome, token });

    // One candidate: replace it unless the rules already did.
    const handle = (raw: string, kind: DetectedKind) => {
      const mapped = session.scrubText(raw, { loose: true }).trim();
      const whole = /^[A-Z]+_\d+$/.test(mapped) ? mapped : undefined;
      if (whole || HAS_TOKEN.test(mapped)) {
        const token = whole ?? HAS_TOKEN.exec(mapped)![0];
        if (whole && sent.includes(raw) && replaceAll(raw, token)) {
          // The rules match it on its own but missed it in the full question.
          replacements.push({ original: raw, token, kind: token.replace(/_\d+$/, "") as EntityKind, source: "on-device" });
          add("replaced", token);
        } else {
          markBoth(replacements, token);
          add("also-rules", token);
        }
        return;
      }
      const ruled = replacements.find((r) => r.source === "rules" && (r.original === raw || r.original.endsWith(` ${raw}`)));
      if (ruled) {
        ruled.source = "both";
        return add("also-rules", ruled.token);
      }
      // ISO dates were shifted by the rules; re-tokenizing the shifted value
      // would map it back to the wrong date.
      if (HAS_ISO_DATE.test(raw)) return add("date");
      if (kind === "id" && /^\d{1,5}$/.test(raw)) return add("number");
      const lower = raw.toLowerCase();
      if (CLINICAL_ABBREVIATIONS.has(lower.replace(/[^a-z0-9]/g, "")) || session.isClinicalTerm(lower)) return add("clinical");
      if (!hasShapeOf(kind, raw)) return add("not-identifier");
      if (!sent.includes(raw)) return add("covered");
      let token: string;
      let entity: EntityKind;
      if (kind === "person") {
        ({ token, kind: entity } = session.resolvePerson(raw));
      } else {
        entity = KIND_MAP[kind] ?? "ID";
        token = session.tokenFor(entity, raw);
      }
      if (!replaceAll(raw, token)) return add("covered");
      replacements.push({ original: raw, token, kind: entity, source: "on-device" });
      add("replaced", token);
    };

    if (item.kind === "person" || item.kind === "location") {
      const { runs, reasons } = nameRuns(text, session, item.kind === "location");
      for (const run of runs) handle(run, item.kind);
      if (!runs.length) {
        // Nothing name-like: say why. A placeholder in the span means the rules got it.
        const token = HAS_TOKEN.exec(session.scrubText(text, { loose: true }))?.[0];
        if (token) { markBoth(replacements, token); add("also-rules", token); }
        else add(reasons.has("clinical") ? "clinical" : reasons.has("role") ? "role" : "not-identifier");
      }
    } else if (item.kind === "date") {
      // Only the date itself, not the words Nano included around it.
      if (HAS_ISO_DATE.test(text)) add("date");
      const parts = text.replace(/\d{4}-\d{2}-\d{2}/g, " ").match(DATE_PART) ?? [];
      for (const part of parts) handle(part.trim(), "date");
      if (!results.length) {
        const ruled = replacements.find((r) => r.kind === "DATE" && r.source !== "on-device" && (r.original === text || r.original.endsWith(` ${text}`)));
        if (ruled) {
          ruled.source = "both";
          add("also-rules", ruled.token);
        } else {
          add("not-identifier");
        }
      }
    } else {
      handle(text, item.kind);
    }

    const replaced = results.filter((r) => r.outcome === "replaced");
    const also = results.filter((r) => r.outcome === "also-rules");
    const tokens = (rs: typeof results) => [...new Set(rs.map((r) => r.token!))].join(", ");
    if (replaced.length) findings.push({ text, kind: item.kind, outcome: "replaced", token: tokens(replaced) });
    else if (also.length) findings.push({ text, kind: item.kind, outcome: "also-rules", token: tokens(also) });
    else findings.push({ text, kind: item.kind, outcome: results[0]?.outcome ?? "covered" });
  }
  return sent;
}

const QUESTION_WORD_RE = /[\p{L}\p{M}][\p{L}\p{M}\p{N}'’-]*/gu;
const AMBIGUOUS_AT_SENTENCE_START = new Set(
  "will may see rich bee price fay white mark grant bill hope joy rose faith june april august".split(" "),
);
const LOCATIVE_BEFORE = /(?:^|[^\p{L}])(?:in|from|at|near|around|to|and|or|of|lives|live|living)\s+$/iu;
const ZIP_RE = /\b(zip(?:\s*code)?|postal\s+code)(\s*:?\s*)(\d{5}(?:-\d{4})?)\b/gi;

function sentenceStart(before: string): boolean {
  const trimmed = before.trimEnd();
  return trimmed === "" || /[.!?:\n]$/.test(trimmed);
}

export function replaceBareIdentifiers(text: string, session: PrivacySession, replacements: Replacement[]): string {
  const withZips = text.replace(ZIP_RE, (_m, label: string, sep: string, zip: string) => {
    const token = session.tokenFor("LOCATION", zip);
    replacements.push({ original: zip, token, kind: "LOCATION", source: "rules" });
    return `${label}${sep}${token}`;
  });

  const words = [...withZips.matchAll(QUESTION_WORD_RE)].map((m) => {
    const w = m[0].replace(/(?:['’]s|['’-]+)$/iu, "");
    return { w, start: m.index!, end: m.index! + w.length };
  }).filter((x) => x.w.length > 0);

  let out = "";
  let pos = 0;
  for (let i = 0; i < words.length; i++) {
    const a = words[i];
    const before = withZips.slice(0, a.start);

    if (LOCATIVE_BEFORE.test(before.slice(-24))) {
      let townEnd = -1;
      for (let n = Math.min(session.maxTownWords, words.length - i); n >= 1 && townEnd < 0; n--) {
        const last = words[i + n - 1];
        const phrase = withZips.slice(a.start, last.end);
        if (/^[^\n]*$/.test(phrase) && session.isTown(phrase.replace(/\s+/g, " "))) townEnd = i + n - 1;
      }
      if (townEnd >= 0) {
        const surface = withZips.slice(a.start, words[townEnd].end);
        const token = session.tokenFor("LOCATION", surface.replace(/\s+/g, " "));
        replacements.push({ original: surface, token, kind: "LOCATION", source: "rules" });
        out += withZips.slice(pos, a.start) + token;
        pos = words[townEnd].end;
        i = townEnd;
        continue;
      }
    }

    if (!session.isDirectoryNameWord(a.w)) continue;
    if (notNameReason(a.w, session, false) !== null) continue;
    if (sentenceStart(before) && AMBIGUOUS_AT_SENTENCE_START.has(a.w.toLowerCase())) continue;
    const { token, kind } = session.resolvePerson(a.w);
    replacements.push({ original: a.w, token, kind, source: "rules" });
    out += withZips.slice(pos, a.start) + token;
    pos = a.end;
  }
  return out + withZips.slice(pos);
}

/** A rules replacement that Nano found as well. */
function markBoth(replacements: Replacement[], token: string): void {
  for (const r of replacements) if (r.token === token && r.source === "rules") r.source = "both";
}

/**
 * Two passes, both on this machine:
 * 1. Gemini Nano reads the doctor's own words and lists names, places, contacts,
 *    IDs and dates, including ones no rule could know (misspellings, relatives,
 *    towns, free-text dates).
 * 2. Rules run on the same original text as a safety net: every patient name in
 *    the directory, UUIDs, emails, phones, SSNs, and the ISO date shift.
 * Nano's findings are then merged into the rules' output.
 *
 * If Nano can't run, the result says so (method "rules") and the UI must ask
 * the doctor to confirm before sending; it is never sent silently.
 */
export async function redactQuestion(
  text: string,
  session: PrivacySession,
  detect: (chunk: string) => Promise<Detected[]> = detectIdentifiers,
): Promise<RedactionResult> {
  const started = performance.now();
  const detected: Detected[] = [];
  let note: string | undefined;
  try {
    for (const chunk of chunkText(text)) detected.push(...(await detect(chunk)));
  } catch (err) {
    note = (err as Error).message;
  }
  const onDeviceMs = Math.round(performance.now() - started);

  const replacements: Replacement[] = [];
  const dated = rewriteQuestionDates(text);
  const scrubbed = replaceBareIdentifiers(session.scrubText(dated.text, { loose: true, replacements }), session, replacements);
  for (const r of dated.rewrites) {
    replacements.push({ original: r.original, token: session.shiftOutbound(r.rewritten), kind: "DATE", source: "rules" });
  }
  if (note !== undefined) return { original: text, sent: scrubbed, replacements, method: "rules", note };

  const nanoFindings: NanoFinding[] = [];
  const sent = applyDetections(scrubbed, detected, session, replacements, nanoFindings);
  return { original: text, sent, replacements, method: "on-device", onDeviceMs, nanoFindings };
}
