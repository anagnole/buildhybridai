/**
 * Local pseudonymization for one conversation.
 *
 * Everything identifying is swapped for a stable placeholder (PATIENT_1,
 * ENCOUNTER_2, ...) before it is sent to the cloud, and swapped back when the
 * cloud's tool calls and answers come in. The mapping lives only in this
 * browser tab. Dates are shifted by one random offset per conversation, which
 * hides real dates but keeps every interval exact.
 */

export type EntityKind =
  | "PATIENT"
  | "PERSON"
  | "ENCOUNTER"
  | "CLINICIAN"
  | "FACILITY"
  | "LOCATION"
  | "CONTACT"
  | "ID"
  | "DATE"
  | "DOC";

export interface Entity {
  token: string;
  kind: EntityKind;
  /** Value used when the token comes back as a tool argument (e.g. the patient UUID). */
  real: string;
  /** Value shown to the doctor (e.g. the patient's name). */
  display: string;
}

export interface DirectoryEntry {
  patient_id: string;
  first_name: string;
  last_name: string;
  birth_date: string | null;
  city?: string | null;
}

export interface Replacement {
  original: string;
  token: string;
  kind: EntityKind;
  /** Who found it: the rules, Gemini Nano, or both. */
  source: "rules" | "on-device" | "both";
}

/** What de-identifying one tool result removed or changed. */
export interface DeidStats {
  droppedFields: string[];
  tokens: string[];
  datesShifted: number;
}

const KINDS = "PATIENT|PERSON|ENCOUNTER|CLINICIAN|FACILITY|LOCATION|CONTACT|ID|DATE|DOC";
/** Bracketed tokens lose their brackets; a bare token inside other brackets keeps them. */
const TOKEN_RE = new RegExp(`\\[(?:${KINDS})_\\d+\\]|\\b(?:${KINDS})_\\d+\\b`, "g");
const WHOLE_TOKEN_RE = new RegExp(`^\\[?((?:${KINDS})_\\d+)\\]?$`);
const ISO_DATE_RE = /\b(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
const IS_ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
/** "Mr ", "Mrs. ", "Dr ", "patient " directly before a word. */
const TITLE_BEFORE = /(?:^|[^\p{L}])(?:mr|mrs|ms|miss|mx|dr|prof|patient|pt)\.?\s+$/iu;
/** A word: starts with a letter, may contain letters, digits, apostrophes, hyphens. */
const WORD_RE = /[\p{L}\p{M}][\p{L}\p{M}\p{N}'’-]*/gu;
/** Possessive 's / ’s, or apostrophes and hyphens left dangling at the end of a word. */
const POSSESSIVE_OR_TRAILING = /(?:['’]s|['’-]+)$/iu;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g;
const PHONE_RE = /(?:\+?1[\s.-]?)?(?:\(\d{3}\)\s?|\b\d{3}[\s.-])\d{3}[\s.-]\d{4}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;

/** Fields removed outright: they identify a person and no clinical question needs them. */
const DROP_KEYS = new Set([
  "first_name", "last_name", "maiden", "prefix", "suffix",
  "address", "street", "city", "county", "zip", "zipcode", "postal_code",
  "lat", "lon", "latitude", "longitude",
  "ssn", "drivers", "passport", "phone", "email",
]);
const CLINICIAN_PARENTS = /provider|clinician|practitioner|physician/i;
/** age, age_years, age_at_diagnosis, ... (get_patient_age returns age_years). */
const AGE_KEY = /^age(_years|_at_\w+)?$/;
const DAY_MS = 86_400_000;

function stripDigits(s: string): string {
  return s.replace(/\d+/g, "");
}

/** "Baumbach677, Jayson808" / "jayson  baumbach" → "jayson baumbach" */
function nameKey(surface: string): string {
  let s = stripDigits(surface.normalize("NFC")).trim();
  if (s.includes(",")) {
    const [last, first] = s.split(",", 2);
    s = `${first.trim()} ${last.trim()}`;
  }
  return s.toLowerCase().replace(/\s+/g, " ");
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function addToSetMap(map: Map<string, Set<string>>, key: string, id: string) {
  if (!key) return;
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  set.add(id);
}

function ageOn(birthIso: string, now = new Date()): number {
  const b = new Date(birthIso);
  let age = now.getUTCFullYear() - b.getUTCFullYear();
  const m = now.getUTCMonth() - b.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < b.getUTCDate())) age--;
  return age;
}

export class PrivacySession {
  /** Days added to every real date before it leaves the device. */
  readonly shiftDays: number;

  private byToken = new Map<string, Entity>();
  private byKey = new Map<string, Entity>();
  private counters = new Map<EntityKind, number>();

  private patients = new Map<string, DirectoryEntry>();
  private fullNames = new Map<string, Set<string>>();
  private suffixedNames = new Map<string, Set<string>>();
  /** Case-sensitive, for spotting a surname in free text ("Price", not "price"). */
  private lastNames = new Map<string, Set<string>>();
  /** Case-insensitive, for resolving a name already known to be a person. */
  private lastNamesLower = new Map<string, Set<string>>();
  private firstNames = new Map<string, Set<string>>();
  private towns = new Set<string>();
  readonly maxTownWords: number;
  /** Most words a directory full name spans, e.g. "Mary Ann Smith" is 3. */
  private maxNameWords = 2;
  /** Words from the database's medical terms, minus any that are also patient names. */
  private clinicalWords = new Set<string>();

  constructor(directory: DirectoryEntry[], shiftDays?: number, clinicalVocabulary: Iterable<string> = []) {
    // Shift back 90–540 days; never zero, so no real date leaks by accident.
    this.shiftDays = shiftDays ?? -(90 + Math.floor(Math.random() * 451));

    for (const p of directory) {
      this.patients.set(p.patient_id, p);
      const first = stripDigits((p.first_name ?? "").normalize("NFC")).trim();
      const last = stripDigits((p.last_name ?? "").normalize("NFC")).trim();
      addToSetMap(this.fullNames, nameKey(`${first} ${last}`), p.patient_id);
      for (const word of [p.first_name, p.last_name]) {
        if (word && /\d/.test(word)) addToSetMap(this.suffixedNames, word.normalize("NFC").toLowerCase(), p.patient_id);
      }
      if (last.length >= 3) {
        addToSetMap(this.lastNames, last, p.patient_id);
        addToSetMap(this.lastNamesLower, last.toLowerCase(), p.patient_id);
      }
      if (first.length >= 3) addToSetMap(this.firstNames, first, p.patient_id);
      const city = (p.city ?? "").normalize("NFC").trim();
      if (city.length >= 3) this.towns.add(city);
    }
    this.maxTownWords = Math.max(1, ...[...this.towns].map((t) => t.split(/\s+/).length));

    for (const key of this.fullNames.keys()) {
      this.maxNameWords = Math.max(this.maxNameWords, key.split(" ").length);
    }

    const nameWords = new Set<string>();
    for (const key of this.fullNames.keys()) for (const w of key.split(" ")) nameWords.add(w.toLowerCase());
    for (const w of clinicalVocabulary) {
      const word = w.toLowerCase();
      if (!nameWords.has(word)) this.clinicalWords.add(word);
    }
  }

  /**
   * True when every word of `surface` is a medical term from the database
   * ("diabetes", "Hypertension") and none is a patient's name.
   */
  isClinicalTerm(surface: string): boolean {
    const words = surface.toLowerCase().match(WORD_RE) ?? [];
    return words.length > 0 && words.every((w) => this.clinicalWords.has(w.replace(/['’]s$/, "")));
  }

  /**
   * Finds directory names in `text` by looking words up in maps, so the cost
   * is linear in the text whatever the directory size. Matches, in order of
   * preference at each position: "First Last" (any case, with or without
   * Synthea's digit suffixes), "Last, First", a digit-suffixed name on its
   * own ("Baumbach677"), and in `loose` mode a capitalized surname after a
   * title ("Mrs Baumbach").
   */
  private replaceNames(text: string, loose: boolean, replace: (surface: string) => string): string {
    const words = [...text.matchAll(WORD_RE)].map((m) => {
      // "Baumbach's" / "Jones'" / "Smith-": the name is the part before the
      // possessive or trailing punctuation; the suffix stays in the text.
      const w = m[0].replace(POSSESSIVE_OR_TRAILING, "");
      return { w, start: m.index!, end: m.index! + w.length };
    }).filter((x) => x.w.length > 0);
    let out = "";
    let pos = 0;
    for (let i = 0; i < words.length; i++) {
      const a = words[i];
      let endIdx = -1;

      // "First [Middle] Last": consecutive words separated only by whitespace.
      for (let n = Math.min(this.maxNameWords, words.length - i); n >= 2 && endIdx < 0; n--) {
        let joined = a.w;
        let ok = true;
        for (let j = 1; j < n; j++) {
          if (!/^\s+$/.test(text.slice(words[i + j - 1].end, words[i + j].start))) {
            ok = false;
            break;
          }
          joined += " " + words[i + j].w;
        }
        if (ok && this.fullNames.has(nameKey(joined))) endIdx = i + n - 1;
      }
      // "Last, First [Middle]"
      const b = words[i + 1];
      if (endIdx < 0 && b && /^,\s*$/.test(text.slice(a.end, b.start))) {
        let given = b.w;
        for (let n = 1; i + n < words.length && n < this.maxNameWords && endIdx < 0; n++) {
          if (n > 1) {
            if (!/^\s+$/.test(text.slice(words[i + n - 1].end, words[i + n].start))) break;
            given += " " + words[i + n].w;
          }
          if (this.fullNames.has(nameKey(`${a.w}, ${given}`))) endIdx = i + n;
        }
      }
      if (endIdx < 0 && this.suffixedNames.has(a.w.normalize("NFC").toLowerCase())) endIdx = i;
      // A bare surname only after a title: many surnames are also ordinary
      // words ("White blood cells", "Will the patient…"). Bare surnames
      // without a title are left to the on-device model.
      if (
        endIdx < 0 &&
        loose &&
        this.lastNames.has(stripDigits(a.w.normalize("NFC"))) &&
        TITLE_BEFORE.test(text.slice(Math.max(0, a.start - 12), a.start))
      ) {
        endIdx = i;
      }

      if (endIdx >= 0) {
        const end = words[endIdx].end;
        out += text.slice(pos, a.start) + replace(text.slice(a.start, end));
        pos = end;
        i = endIdx;
      }
    }
    return out + text.slice(pos);
  }

  /**
   * Patients named in `text` (full name, "Last, First", a suffixed name, a
   * title + surname, or a patient UUID), with where each mention is. Unlike
   * scrubText it creates no tokens, so it can be used to decide what to do
   * with a question before anything is redacted.
   */
  findPatients(text: string): { mentions: { start: number; end: number; ids: string[] }[] } {
    const mentions: { start: number; end: number; ids: string[] }[] = [];
    for (const m of text.matchAll(UUID_RE)) {
      const id = this.patients.has(m[0]) ? m[0] : m[0].toLowerCase();
      mentions.push({ start: m.index!, end: m.index! + m[0].length, ids: this.patients.has(id) ? [id] : [] });
    }
    // replaceNames reports surfaces, not offsets; walk forward to place each one.
    let from = 0;
    this.replaceNames(text, true, (surface) => {
      const start = text.indexOf(surface, from);
      from = start + surface.length;
      mentions.push({ start, end: from, ids: [...this.patientIdsFor(surface)] });
      return surface;
    });
    return { mentions: mentions.sort((a, b) => a.start - b.start) };
  }

  /** Same lookup as resolvePerson, without creating a token. */
  private patientIdsFor(surface: string): Set<string> {
    const key = nameKey(surface);
    let ids = this.suffixedNames.get(surface.normalize("NFC").trim().toLowerCase()) ?? this.fullNames.get(key);
    if (!ids && !key.includes(" ")) ids = this.lastNamesLower.get(key);
    return ids ?? new Set();
  }

  patientName(patientId: string): string | undefined {
    const p = this.patients.get(patientId);
    return p ? `${stripDigits(p.first_name).trim()} ${stripDigits(p.last_name).trim()}` : undefined;
  }

  isDirectoryNameWord(word: string): boolean {
    const w = stripDigits(word.normalize("NFC"));
    return this.lastNames.has(w) || this.firstNames.has(w);
  }

  isTown(phrase: string): boolean {
    return this.towns.has(phrase.normalize("NFC"));
  }

  shiftOutbound(text: string): string {
    return this.shiftDatesIn(text, 1);
  }

  // ─── Tokens ────────────────────────────────────────────────────────────

  tokenFor(kind: EntityKind, real: string, display = real): string {
    const key = `${kind}|${real}`;
    const existing = this.byKey.get(key);
    if (existing) return existing.token;
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    const entity: Entity = { token: `${kind}_${n}`, kind, real, display };
    this.byKey.set(key, entity);
    this.byToken.set(entity.token, entity);
    return entity.token;
  }

  patientToken(patientId: string): string {
    const p = this.patients.get(patientId);
    const display = p ? `${p.first_name} ${p.last_name}` : patientId;
    return this.tokenFor("PATIENT", patientId, display);
  }

  entity(token: string): Entity | undefined {
    return this.byToken.get(token);
  }

  /** Map a person's name to a patient token when it is unambiguous, else a PERSON token. */
  resolvePerson(surface: string): { token: string; kind: EntityKind } {
    const ids = this.patientIdsFor(surface);
    if (ids.size === 1) {
      const [id] = ids;
      return { token: this.patientToken(id), kind: "PATIENT" };
    }
    return { token: this.tokenFor("PERSON", stripDigits(surface).trim() || surface), kind: "PERSON" };
  }

  // ─── Dates ─────────────────────────────────────────────────────────────

  /** Shift a calendar date; null (leave as written) if it isn't a real date like 2021-02-30. */
  private moveDate(y: string, m: string, d: string, days: number): string | null {
    const year = Number(y);
    const month = Number(m);
    const day = Number(d);
    if (year < 1000) return null;
    const base = new Date(Date.UTC(year, month - 1, day));
    if (base.getUTCFullYear() !== year || base.getUTCMonth() !== month - 1 || base.getUTCDate() !== day) {
      return null;
    }
    return new Date(base.getTime() + days * DAY_MS).toISOString().slice(0, 10);
  }

  private shiftDatesIn(text: string, direction: 1 | -1, stats?: DeidStats): string {
    return text.replace(ISO_DATE_RE, (match, y, m, d) => {
      const moved = this.moveDate(y, m, d, this.shiftDays * direction);
      if (!moved) return match;
      if (stats) stats.datesShifted++;
      return moved;
    });
  }

  // ─── Outbound: real → placeholder ──────────────────────────────────────

  /**
   * Rule-based scrubbing of free text. `loose` also matches surnames on their
   * own, which is right for the doctor's question but too eager for data.
   */
  scrubText(
    text: string,
    opts: { loose?: boolean; replacements?: Replacement[]; stats?: DeidStats } = {},
  ): string {
    const record = (original: string, token: string, kind: EntityKind) => {
      opts.replacements?.push({ original, token, kind, source: "rules" });
      opts.stats?.tokens.push(token);
      return token;
    };

    let out = text.replace(UUID_RE, (id) => {
      const lower = id.toLowerCase();
      if (this.patients.has(lower)) return record(id, this.patientToken(lower), "PATIENT");
      if (this.patients.has(id)) return record(id, this.patientToken(id), "PATIENT");
      return record(id, this.tokenFor("ID", id), "ID");
    });

    const person = (surface: string) => {
      const { token, kind } = this.resolvePerson(surface);
      return record(surface, token, kind);
    };
    out = this.replaceNames(out, opts.loose ?? false, person);

    out = out
      .replace(EMAIL_RE, (s) => record(s, this.tokenFor("CONTACT", s), "CONTACT"))
      .replace(SSN_RE, (s) => record(s, this.tokenFor("ID", s), "ID"))
      .replace(PHONE_RE, (s) => record(s, this.tokenFor("CONTACT", s), "CONTACT"));

    return this.shiftDatesIn(out, 1, opts.stats);
  }

  /** De-identify a tool result before it is sent to the cloud. */
  deidentify(value: unknown, contextPatientId?: string): { value: unknown; stats: DeidStats } {
    const stats: DeidStats = { droppedFields: [], tokens: [], datesShifted: 0 };
    const owner = contextPatientId && this.patients.has(contextPatientId) ? contextPatientId : undefined;
    const out = this.deidValue(value, stats, undefined, owner);
    stats.droppedFields = [...new Set(stats.droppedFields)];
    stats.tokens = [...new Set(stats.tokens)];
    return { value: out, stats };
  }

  private deidValue(v: unknown, stats: DeidStats, parentKey: string | undefined, owner: string | undefined): unknown {
    if (typeof v === "string") return this.scrubText(v, { stats });
    if (Array.isArray(v)) return v.map((x) => this.deidValue(x, stats, parentKey, owner));
    if (!isPlainObject(v)) return v;

    const ownId = typeof v.patient_id === "string" ? v.patient_id : undefined;
    const objOwner = ownId ?? (parentKey === "patient" || parentKey === undefined ? owner : undefined);
    const hadName = "first_name" in v || "last_name" in v;
    const out: Record<string, unknown> = {};

    for (const [k, val] of Object.entries(v)) {
      if (DROP_KEYS.has(k)) {
        stats.droppedFields.push(k);
        continue;
      }
      if (typeof val === "string") {
        if (k === "patient_id") {
          out[k] = this.patientToken(val);
          stats.tokens.push(out[k] as string);
          continue;
        }
        if (k === "encounter_id") {
          out[k] = this.tokenFor("ENCOUNTER", val);
          stats.tokens.push(out[k] as string);
          continue;
        }
        if (k === "name" && objOwner && (ownId || parentKey === "patient")) {
          out[k] = this.patientToken(objOwner);
          stats.tokens.push(out[k] as string);
          continue;
        }
        if ((k === "name" && parentKey && CLINICIAN_PARENTS.test(parentKey)) || k === "provider_name") {
          out[k] = this.tokenFor("CLINICIAN", val);
          stats.tokens.push(out[k] as string);
          continue;
        }
        if (k === "organization" || k === "organization_name" || k === "facility" ||
            (k === "name" && parentKey && /organization|facility/i.test(parentKey))) {
          out[k] = this.tokenFor("FACILITY", val);
          stats.tokens.push(out[k] as string);
          continue;
        }
        if (k === "birth_date" && IS_ISO_DATE.test(val)) {
          // The shifted birth date gives exact ages at shifted events, but not
          // relative to today, so the real current age is sent alongside it.
          const age = ageOn(val);
          const death = typeof v.death_date === "string" && IS_ISO_DATE.test(v.death_date) ? v.death_date : null;
          if (death) {
            const atDeath = ageOn(val, new Date(death));
            if (!("age_at_death" in v)) out.age_at_death = atDeath >= 90 ? "90+" : atDeath;
          } else if (!("age_years" in v)) {
            out.age_years = age >= 90 ? "90+" : age;
          }
          if (age >= 90) {
            out[k] = "withheld (age 90+)";
            stats.droppedFields.push(k);
            continue;
          }
        }
      }
      if (AGE_KEY.test(k) && typeof val === "number" && val >= 90) {
        out[k] = "90+";
        continue;
      }
      out[k] = this.deidValue(val, stats, k, objOwner);
    }

    if (hadName && objOwner && !("name" in out)) out.name = this.patientToken(objOwner);
    return out;
  }

  // ─── Inbound: placeholder → real ───────────────────────────────────────

  /** Turn the cloud's tool arguments back into real IDs, names and dates. */
  reidentifyArgs(value: unknown, key?: string): unknown {
    if (typeof value === "string") {
      const whole = WHOLE_TOKEN_RE.exec(value.trim());
      const entity = whole ? this.byToken.get(whole[1]) : undefined;
      if (entity) {
        const wantsId = key !== undefined && (key === "id" || key.endsWith("_id"));
        if (entity.kind === "PATIENT") return wantsId ? entity.real : entity.display;
        return entity.real;
      }
      return this.reidentifyText(value);
    }
    if (Array.isArray(value)) return value.map((x) => this.reidentifyArgs(x, key));
    if (isPlainObject(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = this.reidentifyArgs(v, k);
      return out;
    }
    return value;
  }

  /** Make cloud text readable for the doctor: real names back, real dates back. */
  reidentifyText(text: string): string {
    // Dates first: restored values (e.g. a saved filename) can contain real
    // dates, which must not be shifted a second time.
    return this.shiftDatesIn(text, -1).replace(TOKEN_RE, (match) => {
      const token = match.replace(/^\[|\]$/g, "");
      const entity = this.byToken.get(token);
      if (!entity) return match;
      return entity.kind === "PATIENT" || entity.kind === "PERSON" ? entity.display : entity.real;
    });
  }
}
