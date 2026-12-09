import { generateText } from "ai";
import { createSessionTitleModel } from "./model";

/** Each side of the opening exchange is clipped so the title call stays tiny. */
export const MAX_TITLE_EXCHANGE_CHARS = 1500;
/** A 2–4 word title needs well under this; the cap stops a rambling reply. */
const MAX_TITLE_OUTPUT_TOKENS = 24;
/** Session tabs fit about four words, so anything longer gets cut. */
const MAX_TITLE_WORDS = 4;
/** Hard guard on length in case the model returns one very long "word". */
const MAX_TITLE_CHARS = 40;
const TITLE_TIMEOUT_MS = 15_000;

const TITLE_INSTRUCTIONS = `You label conversation tabs in the assistant sidebar of a writing app.
Read the opening exchange between a writer and their editing assistant and reply with a title of 2 to 4 words that says what the conversation is about.
Examples: "Tighten the intro", "Hugo front matter", "Title metaphor ideas", "Fix comma splices".
Use sentence case. Reply with the title only: no quotes, no trailing punctuation, no emoji.`;

/**
 * Cleans a raw model reply into a tab title: first line only, no wrapping
 * quotes or "Title:" prefix, no trailing punctuation, at most four words.
 * Example: `"Title: Tighten the opening paragraph today."` -> "Tighten the opening paragraph".
 * Returns null when nothing usable is left.
 */
function sanitizeTitle(raw: string): string | null {
  const firstLine = raw.trim().split("\n")[0] ?? "";
  const cleaned = firstLine
    .replace(/^title\s*:\s*/i, "")
    .replace(/^["'“‘`*_#\s]+|["'”’`*_\s]+$/g, "")
    .replace(/[.!?:;,]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  const words = cleaned.split(" ").slice(0, MAX_TITLE_WORDS).join(" ");
  const title = words.slice(0, MAX_TITLE_CHARS).trim();
  return title.length > 0 ? title : null;
}

/**
 * Asks the cheap title model for a 2–4 word summary of a conversation's
 * opening exchange, e.g. a question about Hugo slugs -> "Hugo slug collisions".
 */
export async function generateSessionTitle({
  userText,
  assistantText,
}: {
  userText: string;
  assistantText: string;
}): Promise<string | null> {
  const exchange = [
    `<user>${userText.slice(0, MAX_TITLE_EXCHANGE_CHARS)}</user>`,
    assistantText
      ? `<assistant>${assistantText.slice(0, MAX_TITLE_EXCHANGE_CHARS)}</assistant>`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const { text } = await generateText({
    model: createSessionTitleModel(),
    instructions: TITLE_INSTRUCTIONS,
    messages: [{ role: "user", content: exchange }],
    maxOutputTokens: MAX_TITLE_OUTPUT_TOKENS,
    abortSignal: AbortSignal.timeout(TITLE_TIMEOUT_MS),
  });
  return sanitizeTitle(text);
}
