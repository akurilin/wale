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
