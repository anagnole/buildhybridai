export interface DateRewrite {
  original: string;
  rewritten: string;
}

const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const YEAR = "((?:19|20)\\d{2})";
const NOT_PART_OF_NUMBER_BEFORE = "(?<![\\d/.-])";
const NOT_PART_OF_NUMBER_AFTER = "(?![\\d]|[/.-]\\d)";
const COUNT_NOUN_AFTER = "(?!\\s*(?:%|patients?|people|persons?|cases|visits|encounters|records|times|mg|mcg|ml|units?|iu)\\b)";
const PERIOD = `(?:${MONTH}\\s+)?${NOT_PART_OF_NUMBER_BEFORE}${YEAR}${NOT_PART_OF_NUMBER_AFTER}${COUNT_NOUN_AFTER}`;

const COUNT_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, eighteen: 18, twenty: 20, thirty: 30,
};
const COUNT = `(\\d{1,3}|${Object.keys(COUNT_WORDS).join("|")})`;
const UNIT = "(day|week|month|year)s?";

const PREP_START = new Set(["before", "since", "from", "after"]);
const PREP_END = new Set(["until", "till", "through", "by", "to"]);
const PREP_RANGE = new Set(["in", "during", "of", "on", "for"]);

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function isoOf(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function validIso(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return isoOf(date);
}

function monthNumber(name: string): number {
  return ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(name.slice(0, 3).toLowerCase()) + 1;
}

function lastDayOf(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function periodBounds(monthName: string | undefined, year: string): { start: string; end: string } {
  const y = Number(year);
  if (!monthName) return { start: `${y}-01-01`, end: `${y}-12-31` };
  const m = monthNumber(monthName);
  return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(lastDayOf(y, m))}` };
}

function count(word: string): number {
  return /^\d+$/.test(word) ? Number(word) : COUNT_WORDS[word.toLowerCase()] ?? 1;
}

function minus(today: Date, n: number, unit: string): Date {
  const d = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  const u = unit.toLowerCase().replace(/s$/, "");
  if (u === "day") d.setUTCDate(d.getUTCDate() - n);
  else if (u === "week") d.setUTCDate(d.getUTCDate() - 7 * n);
  else if (u === "month") d.setUTCMonth(d.getUTCMonth() - n);
  else d.setUTCFullYear(d.getUTCFullYear() - n);
  return d;
}

function twoDigitYear(yy: number, today: Date): number {
  const century = yy <= today.getFullYear() % 100 ? 2000 : 1900;
  return century + yy;
}

export function rewriteQuestionDates(text: string, today = new Date()): { text: string; rewrites: DateRewrite[] } {
  const rewrites: DateRewrite[] = [];
  let out = text;
  const apply = (re: RegExp, fn: (...m: string[]) => string | null) => {
    out = out.replace(re, (...args) => {
      const match = args[0] as string;
      const rewritten = fn(...(args as string[]));
      if (rewritten === null || rewritten === match) return match;
      rewrites.push({ original: match, rewritten });
      return rewritten;
    });
  };
  const todayIso = isoOf(minus(today, 0, "day"));

  apply(
    new RegExp(`\\b(?:(?:in|within|over|during)\\s+)?(?:the\\s+)?(?:last|past|previous)\\s+${COUNT}\\s+${UNIT}\\b`, "gi"),
    (_m, n, unit) => `since ${isoOf(minus(today, count(n), unit))}`,
  );
  apply(new RegExp(`\\b${COUNT}\\s+${UNIT}\\s+ago\\b`, "gi"), (_m, n, unit) => `around ${isoOf(minus(today, count(n), unit))}`);
  apply(/\b(?:(?:in|during)\s+)?(last|this)\s+(year|month)\b/gi, (_m, which, unit) => {
    const y = today.getFullYear();
    const m = today.getMonth() + 1;
    if (unit.toLowerCase() === "year") {
      return which.toLowerCase() === "last" ? `between ${y - 1}-01-01 and ${y - 1}-12-31` : `since ${y}-01-01`;
    }
    if (which.toLowerCase() === "this") return `since ${y}-${pad(m)}-01`;
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    return `between ${py}-${pad(pm)}-01 and ${py}-${pad(pm)}-${pad(lastDayOf(py, pm))}`;
  });
  apply(/\btoday\b/gi, () => todayIso);
  apply(/\byesterday\b/gi, () => isoOf(minus(today, 1, "day")));

  apply(
    new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+${YEAR}\\b`, "gi"),
    (_m, mon, d, y) => validIso(Number(y), monthNumber(mon), Number(d)),
  );
  apply(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH},?\\s+${YEAR}\\b`, "gi"),
    (_m, d, mon, y) => validIso(Number(y), monthNumber(mon), Number(d)),
  );
  apply(/(?<![\d/.-])(\d{1,2})([/-])(\d{1,2})\2(\d{4}|\d{2})(?![\d/.-])/g, (_m, a, _sep, b, y) => {
    const year = y.length === 2 ? twoDigitYear(Number(y), today) : Number(y);
    const first = Number(a);
    const second = Number(b);
    return first > 12 ? validIso(year, second, first) : validIso(year, first, second);
  });
  apply(/(?<![\d/.-])(\d{1,2})\.(\d{1,2})\.(\d{4})(?![\d/.-])/g, (_m, d, m, y) => validIso(Number(y), Number(m), Number(d)));

  apply(
    new RegExp(`\\bbetween\\s+${PERIOD}\\s+and\\s+${PERIOD}`, "gi"),
    (_m, m1, y1, m2, y2) => `between ${periodBounds(m1, y1).start} and ${periodBounds(m2, y2).end}`,
  );
  apply(
    new RegExp(`\\b(before|prior to|after|since|from|until|till|through|by|to|in|during|of|on|for)\\s+(?:the\\s+year\\s+)?${PERIOD}`, "gi"),
    (_m, prep, mon, y) => {
      const p = prep.toLowerCase();
      const { start, end } = periodBounds(mon, y);
      if (p === "after") return `${prep} ${end}`;
      if (PREP_START.has(p) || p === "prior to") return `${prep} ${start}`;
      if (PREP_END.has(p)) return `${prep} ${end}`;
      if (PREP_RANGE.has(p)) return `between ${start} and ${end}`;
      return null;
    },
  );
  apply(new RegExp(`\\b${MONTH}\\s+${NOT_PART_OF_NUMBER_BEFORE}${YEAR}${NOT_PART_OF_NUMBER_AFTER}`, "gi"), (_m, mon, y) => {
    const { start, end } = periodBounds(mon, y);
    return `${start} to ${end}`;
  });

  return { text: out, rewrites };
}
