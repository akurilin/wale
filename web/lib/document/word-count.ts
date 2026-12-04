import type { Value } from "platejs";

export type DocumentWordStats = {
  words: number;
  characters: number;
};

const WORD_SEPARATOR_RE = /[\s\u2013\u2014]+/;
const HAS_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

/** Counts words in a plain-text string, treating em/en dashes as separators and ignoring bare punctuation. */
export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  let count = 0;
  for (const token of trimmed.split(WORD_SEPARATOR_RE)) {
    if (token.length > 0 && HAS_WORD_CHAR_RE.test(token)) {
      count += 1;
    }
  }
  return count;
}

function extractNodePlainText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  if ("text" in node && typeof (node as { text?: unknown }).text === "string") {
    return (node as { text: string }).text;
  }
  if (
    "children" in node &&
    Array.isArray((node as { children?: unknown[] }).children)
  ) {
    return (node as { children: unknown[] }).children
      .map(extractNodePlainText)
      .join("");
  }
  return "";
}

/** Computes total word and character counts across a Plate document value. */
export function getDocumentWordStats(value: Value): DocumentWordStats {
  if (!Array.isArray(value) || value.length === 0) {
    return { words: 0, characters: 0 };
  }

  let words = 0;
  let characters = 0;

  for (const block of value) {
    const text = extractNodePlainText(block);
    words += countWords(text);
    characters += text.length;
  }

  return { words, characters };
}

/** Computes word and character counts for an optional selection string. */
export function getTextWordStats(text: string | undefined): DocumentWordStats | null {
  if (!text) return null;
  const words = countWords(text);
  if (words === 0) return null;
  return {
    words,
    characters: text.length,
  };
}
