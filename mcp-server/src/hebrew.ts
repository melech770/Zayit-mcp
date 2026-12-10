/**
 * Hebrew text handling, ported from the app's search layer
 * (SeforimLibrary/search/.../HebrewTextUtils.kt and SearchQueryParser.kt).
 *
 * The same normalization runs on the searched text and on the query, so a
 * pointed text and an unpointed query still meet.
 */

const FINAL_TO_BASE: Record<string, string> = {
  "\u05DA": "\u05DB", // ך -> כ
  "\u05DD": "\u05DE", // ם -> מ
  "\u05DF": "\u05E0", // ן -> נ
  "\u05E3": "\u05E4", // ף -> פ
  "\u05E5": "\u05E6", // ץ -> צ
};

/** Teamim, nikud, meteg, rafe, dots; then maqaf, gershayim, final letters. */
export function normalizeHebrew(input: string): string {
  if (!input) return "";
  let s = input.normalize("NFC");
  s = s.replace(/[\u0591-\u05BD\u05BF\u05C1-\u05C5\u05C7]/g, "");
  s = s.replace(/\u05BE/g, " ");
  s = s.replace(/[\u05F3\u05F4]/g, "");
  // An ASCII quote between two Hebrew letters is an acronym mark (רש"י), not punctuation
  s = s.replace(/(?<=[\u05D0-\u05EA])"+?(?=[\u05D0-\u05EA])/g, "");
  s = s.replace(/[ךםןףץ]/g, (c) => FINAL_TO_BASE[c] ?? c);
  return s.replace(/\s+/g, " ").trim();
}

/** Words of a normalized text, for the full-text index and queries. */
export function tokenize(input: string): string[] {
  return input
    .split(/[^\p{L}\p{N}]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

export interface ParsedQuery {
  /** Text inside double quotes: searched as an exact ordered phrase. */
  phrases: string[];
  /** The rest of the query. */
  freeText: string;
}

function isQuote(c: string): boolean {
  return c === '"' || c === "\u05F4";
}

function isHebrewLetter(c: string | undefined): boolean {
  if (!c) return false;
  const code = c.codePointAt(0) ?? 0;
  return code >= 0x05d0 && code <= 0x05ea;
}

/** Google-style quotes, but רש״י and רמב"ם keep their acronym quote. */
export function parseQuery(raw: string): ParsedQuery {
  if (![...raw].some(isQuote)) return { phrases: [], freeText: raw };

  const phrases: string[] = [];
  let free = "";
  let phrase = "";
  let inQuote = false;
  const chars = [...raw];

  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const acronym = isHebrewLetter(chars[i - 1]) && isHebrewLetter(chars[i + 1]);
    if (isQuote(c) && !acronym) {
      if (inQuote) {
        const p = phrase.trim().replace(/\s+/g, " ");
        if (p) phrases.push(p);
        phrase = "";
        inQuote = false;
      } else {
        inQuote = true;
      }
    } else if (inQuote) {
      phrase += c;
    } else {
      free += c;
    }
  }
  if (inQuote) {
    const p = phrase.trim().replace(/\s+/g, " ");
    if (p) phrases.push(p);
  }
  return { phrases, freeText: free.trim().replace(/\s+/g, " ") };
}

const HTML_ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&ndash;": "–",
  "&mdash;": "—",
};

/** Line content is HTML in the database; a model needs plain text. */
export function stripHtml(html: string): string {
  if (!html) return "";
  let s = html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "");
  s = s.replace(/&[a-z#0-9]+;/gi, (m) => HTML_ENTITIES[m.toLowerCase()] ?? m);
  return s.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

/** Around the first matched word: the line itself when short, else a window. */
export function snippetOf(text: string, terms: string[], maxLength = 320): string {
  const plain = stripHtml(text).replace(/\s+/g, " ");
  if (plain.length <= maxLength) return plain;
  const norm = normalizeHebrew(plain);
  let at = -1;
  for (const term of terms) {
    const t = normalizeHebrew(term);
    if (!t) continue;
    const i = norm.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return plain.slice(0, maxLength).trim() + "…";
  const start = Math.max(0, at - Math.floor(maxLength / 3));
  const end = Math.min(plain.length, start + maxLength);
  return (start > 0 ? "…" : "") + plain.slice(start, end).trim() + (end < plain.length ? "…" : "");
}
