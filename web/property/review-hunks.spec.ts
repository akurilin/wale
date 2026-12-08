import { expect, test } from "@playwright/test";
import fc from "fast-check";
import type { Value } from "platejs";
import {
  buildReviewSession,
  materializeReviewedDoc,
  type ReviewDecision,
} from "@/lib/document/review-hunks";

/**
 * Invariants of the diff-review flow: the assistant proposes an edited doc,
 * the user accepts/rejects each hunk, and we rebuild the final doc.
 *
 *   base ──agent ops──► proposed
 *     └─ buildReviewSession ─► hunks ─ decisions ─► materializeReviewedDoc
 *
 * - accept (or leave pending) everything → exactly the proposed doc
 * - reject everything                    → exactly the base doc
 * - any mix → unique block ids, and every block is a verbatim copy of either
 *   the base or the proposed version of that block (nothing invented/merged)
 */

const NUM_RUNS = 300;
const EMPTY_DOC_PLACEHOLDER_ID = "empty";

type Block = { id: string; type: string; children: Array<Record<string, unknown>> };

const sentence = fc
  .array(fc.stringMatching(/^[a-z]{1,6}$/), { minLength: 1, maxLength: 6 })
  .map((w) => w.join(" "));
const blockType = fc.constantFrom("p", "h1", "h2", "h3", "blockquote");

/** One edit per base block, mirroring the assistant's DocumentOperation set. */
const blockEdit = fc.oneof(
  { weight: 4, arbitrary: fc.constant({ kind: "keep" as const }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("replace_text" as const), text: sentence }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("set_block_type" as const), type: blockType }) },
  { weight: 1, arbitrary: fc.constant({ kind: "apply_mark" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "delete_block" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "split_block" as const }) },
);

const scenario = fc
  .array(
    fc.record({
      type: blockType,
      text: sentence,
      edit: blockEdit,
      insertAfter: fc.option(sentence, { freq: 4 }),
    }),
    { minLength: 1, maxLength: 8 },
  )
  .map((rows) => {
    const base: Block[] = [];
    const proposed: Block[] = [];
    let newIds = 0;
    const freshId = () => `new-${++newIds}`;
    rows.forEach((row, i) => {
      const block: Block = { id: `b${i}`, type: row.type, children: [{ text: row.text }] };
      base.push(block);
      const e = row.edit;
      switch (e.kind) {
        case "keep":
          proposed.push(structuredClone(block));
          break;
        case "replace_text":
          proposed.push({ ...block, children: [{ text: e.text }] });
          break;
        case "set_block_type":
          proposed.push({ ...block, type: e.type });
          break;
        case "apply_mark":
          proposed.push({ ...block, children: [{ text: row.text, bold: true }] });
          break;
        case "delete_block":
          break;
        case "split_block": {
          const at = Math.max(1, Math.floor(row.text.length / 2));
          proposed.push({ ...block, children: [{ text: row.text.slice(0, at) }] });
          proposed.push({ id: freshId(), type: "p", children: [{ text: row.text.slice(at) }] });
          break;
        }
      }
      if (row.insertAfter !== null) {
        proposed.push({ id: freshId(), type: "p", children: [{ text: row.insertAfter }] });
      }
    });
    return { base, proposed };
  });

function materialize(base: Block[], proposed: Block[], decide: (i: number) => ReviewDecision) {
  const session = buildReviewSession(base as unknown as Value, proposed as unknown as Value);
  const decisions = new Map(session.hunks.map((h, i) => [h.id, decide(i)]));
  return materializeReviewedDoc(session.segments, decisions) as unknown as Block[];
}

/** materializeReviewedDoc never returns [] — it substitutes one empty paragraph. */
function orPlaceholder(doc: Block[]): Block[] {
  return doc.length > 0
    ? doc
    : [{ id: EMPTY_DOC_PLACEHOLDER_ID, type: "p", children: [{ text: "" }] }];
}

test.describe("Diff review hunks", () => {
  test("accepting or leaving every hunk pending yields the proposed doc", () => {
    fc.assert(
      fc.property(scenario, fc.constantFrom<ReviewDecision>("accepted", "pending"), ({ base, proposed }, d) => {
        expect(materialize(base, proposed, () => d)).toEqual(orPlaceholder(proposed));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  test("rejecting every hunk restores the base doc", () => {
    fc.assert(
      fc.property(scenario, ({ base, proposed }) => {
        expect(materialize(base, proposed, () => "rejected")).toEqual(base);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  test("any mix of decisions only ever picks whole base or proposed blocks", () => {
    const decision = fc.constantFrom<ReviewDecision>("accepted", "rejected", "pending");
    fc.assert(
      fc.property(scenario, fc.array(decision, { maxLength: 16 }), ({ base, proposed }, picks) => {
        const result = materialize(base, proposed, (i) => picks[i] ?? "pending");
        if (result.length === 1 && result[0].id === EMPTY_DOC_PLACEHOLDER_ID) return;

        const ids = result.map((b) => b.id);
        expect(new Set(ids).size).toBe(ids.length);

        const baseById = new Map(base.map((b) => [b.id, b]));
        const proposedById = new Map(proposed.map((b) => [b.id, b]));
        for (const block of result) {
          const candidates = [baseById.get(block.id), proposedById.get(block.id)];
          expect(candidates).toContainEqual(block);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
