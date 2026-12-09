import type { Value } from "platejs";
import type { PlateBlock } from "@/lib/document/plate-doc";
import { getEditableBlockText } from "@/lib/document/plate-text";
import { z } from "zod";

export const WALKTHROUGH_TOOL = "create_walkthrough";

const text = z.string().trim().min(1);
export const walkthroughSchema = z.object({
  title: text,
  steps: z
    .array(
      z.object({
        title: text.optional(),
        explanation: text,
        passages: z.array(z.object({ blockId: text, quotedText: text })),
      }),
    )
    .min(1),
});

export type Walkthrough = z.infer<typeof walkthroughSchema>;
export type WalkthroughStep = Walkthrough["steps"][number];

// A replay must never silently pick another occurrence after a rewrite.
export function uniqueQuoteOffset(source: string, quote: string) {
  const offset = source.indexOf(quote);
  return offset === source.lastIndexOf(quote) ? offset : -1;
}

// Chat already preserves read_document. Compare prose directly so undo restores
// playback without updating the card or saving another copy of the draft.
const snapshotSchema = z.object({
  blocks: z.array(
    z.object({
      text: z.string(),
      image: z
        .object({ alt: z.string().optional(), caption: z.string().optional() })
        .optional(),
    }),
  ),
});

function normalizeText(blocks: string[]) {
  return blocks.join(" ").replace(/\s+/g, " ").trim();
}

export function snapshotText(result: unknown) {
  const snapshot = snapshotSchema.safeParse(result);
  if (!snapshot.success) return null;
  return normalizeText(
    snapshot.data.blocks.map(({ text, image }) =>
      image ? [image.alt, image.caption].join(" ") : text,
    ),
  );
}

export function draftText(blocks: Value) {
  return normalizeText(
    blocks.map((block) =>
      block.type === "img"
        ? [block.alt, block.caption].join(" ")
        : getEditableBlockText(block as PlateBlock),
    ),
  );
}
