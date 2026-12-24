/**
 * @file hiddenText.ts
 * @description Finds, reveals and normalizes text that reads differently to a
 * person than to a model.
 *
 * Tool descriptions reach the model verbatim, but people read them through an
 * editor or a chat UI that hides some characters. Documented tricks:
 * - Unicode "tag" characters (U+E0000–U+E007F) mirror ASCII invisibly
 *   ("ASCII smuggling"); models read them, screens show nothing.
 * - Bidi controls reorder what is displayed (Trojan Source, CVE-2021-42574).
 * - Zero-width and filler characters split words so filters miss them.
 * - ANSI escape sequences hide text in terminals (Trail of Bits, 2025).
 * - Runs of variation selectors can carry bytes inside an emoji.
 * - Look-alike letters from other scripts ("іgnore" with a Cyrillic і).
 *
 * Interface:
 * - {@link findHidden}: which of those are present, with counts.
 * - {@link reveal}: the text with each hidden run replaced by a visible
 *   marker, tag characters decoded, so a person sees what the model sees.
 * - {@link normalizeForMatching}: a lower-case, NFKC, de-confused form with
 *   hidden characters removed, for pattern matching that the tricks above
 *   should not defeat. Never shown to users.
 * All three are linear in the input length and never throw.
 */

export type HiddenKind = "tag-characters" | "bidi-control" | "zero-width" | "ansi-escape" | "control-character" | "variation-selectors" | "mixed-script";

/** One hidden-character or mixed-script finding detected in untrusted text. */
export interface HiddenFinding {
  readonly kind: HiddenKind;
  readonly count: number;
  /** For tag characters: the ASCII they spell. */
  readonly decoded?: string;
}

const TAGS = /[\u{E0000}-\u{E007F}]+/gu;
const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
// Zero-width, invisible operators, BOM, soft hyphen, combining grapheme joiner, Hangul/Braille fillers.
// U+034F (a combining mark) is kept out of the class so it is not read as part of its neighbour.
const ZERO_WIDTH = /\u034F|[\u00AD\u115F\u1160\u180E\u200B-\u200D\u2060-\u2064\u2800\u3164\uFEFF\uFFA0]/gu;
// eslint-disable-next-line no-control-regex -- the escape character is what we look for
const ANSI = /\u001B/gu;
// C0 controls except tab, newline and carriage return; DEL; C1 controls.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001A\u001C-\u001F\u007F-\u009F]/gu;
// One U+FE0F after an emoji is ordinary; two or more in a row, or any supplementary selector, is not.
const VARIATION_RUN = /[\uFE00-\uFE0F]{2,}|[\u{E0100}-\u{E01EF}]+/gu;
const WORD = /[\p{L}\p{M}]+/gu;
const LATIN = /\p{Script=Latin}/u;
const LOOKALIKE_SCRIPT = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u;

/** Kinds of hidden or deceptive characters in `text`, most serious first. */
export function findHidden(text: string): HiddenFinding[] {
  const findings: HiddenFinding[] = [];
  const tagRuns = text.match(TAGS) ?? [];
  if (tagRuns.length > 0) {
    const count = tagRuns.reduce((n, run) => n + [...run].length, 0);
    findings.push({ kind: "tag-characters", count, decoded: tagRuns.map(decodeTags).join(" ").trim() });
  }
  const add = (kind: HiddenKind, pattern: RegExp) => {
    const count = text.match(pattern)?.length ?? 0;
    if (count > 0) findings.push({ kind, count });
  };
  add("bidi-control", BIDI);
  add("ansi-escape", ANSI);
  add("zero-width", ZERO_WIDTH);
  add("control-character", CONTROL);
  add("variation-selectors", VARIATION_RUN);
  const mixed = (text.match(WORD) ?? []).filter((word) => LATIN.test(word) && LOOKALIKE_SCRIPT.test(word)).length;
  if (mixed > 0) findings.push({ kind: "mixed-script", count: mixed });
  return findings;
}

/** `text` with every hidden run shown as a visible ⟦marker⟧ and tag characters decoded. */
export function reveal(text: string): string {
  return text
    .replace(TAGS, (run) => `⟦hidden tag text: ${JSON.stringify(decodeTags(run))}⟧`)
    .replace(VARIATION_RUN, (run) => `⟦${[...run].length} variation selectors⟧`)
    .replace(BIDI, (ch) => `⟦${codePoint(ch)} bidi⟧`)
    .replace(ANSI, "⟦ESC⟧")
    .replace(ZERO_WIDTH, (ch) => `⟦${codePoint(ch)}⟧`)
    .replace(CONTROL, (ch) => `⟦${codePoint(ch)}⟧`);
}

/**
 * Lower-case text for pattern matching: NFKC (full-width letters and
 * ligatures become ASCII), look-alike letters mapped to Latin, hidden
 * characters removed, tag characters decoded in place, whitespace collapsed.
 */
export function normalizeForMatching(text: string): string {
  const decoded = text.replace(TAGS, (run) => ` ${decodeTags(run)} `);
  const stripped = decoded.replace(BIDI, "").replace(ZERO_WIDTH, "").replace(VARIATION_RUN, "").replace(ANSI, " ").replace(CONTROL, " ");
  let out = "";
  for (const ch of stripped.normalize("NFKC").toLowerCase()) out += CONFUSABLES[ch] ?? ch;
  return out.replace(/\s+/gu, " ");
}

function decodeTags(run: string): string {
  let out = "";
  for (const ch of run) {
    const cp = ch.codePointAt(0)! - 0xe0000;
    if (cp >= 0x20 && cp <= 0x7e) out += String.fromCharCode(cp);
  }
  return out;
}

function codePoint(ch: string): string {
  return `U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
}

/**
 * Lower-case look-alikes of Latin letters from Cyrillic, Greek and others.
 * Not the full Unicode confusables table: the letters that appear in practice
 * when someone disguises English words. Others are a documented gap.
 */
const CONFUSABLES: Readonly<Record<string, string>> = {
  // Cyrillic
  "а": "a", "в": "b", "е": "e", "ё": "e", "һ": "h", "і": "i", "ї": "i", "ј": "j", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p",
  "с": "c", "т": "t", "у": "y", "х": "x", "ѕ": "s", "ԁ": "d", "ԛ": "q", "ԝ": "w", "ӏ": "l", "ɡ": "g",
  // Greek
  "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "ω": "w",
  // Latin look-alikes and others
  "ı": "i", "ℓ": "l", "ꞵ": "b", "ɑ": "a",
};
