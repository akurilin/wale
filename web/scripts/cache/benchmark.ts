import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createTransport, type Usage, type Stage } from "./transport";
import { readUIMessageStream, streamText, type UIMessage } from "ai";
import { assertTestDatabase } from "../../e2e/helpers/database";
import { closeSql, getSql } from "@/lib/db/client";
import { createDocument } from "@/lib/document/storage";
import { readDocumentForAssistant } from "@/lib/document/agent-document";
import type { PruningPolicy } from "@/lib/assistant/context-window";
import {
  computeModelContextLimits,
  DEFAULT_MODEL_CONTEXT_LENGTH,
  DEFAULT_MODEL_MAX_OUTPUT_TOKENS,
  getModelContextLimits,
} from "@/lib/assistant/model-catalog";
import { DEFAULT_DEEP_MODEL_ID, DEFAULT_FAST_MODEL_ID } from "@/lib/assistant/model-ids";
import { buildRequestContextSuffix } from "@/lib/assistant/request-context";
import { prepareAssistantCall } from "@/lib/assistant/run-assistant";
import { answer, essay, expectedText, turns } from "./scenario";

const policies: PruningPolicy[] = ["current", "append-only", "selective"];
const requestedTier = process.env.MODEL ?? "fast";
assert(requestedTier === "fast" || requestedTier === "deep", "MODEL must be fast or deep");
const tier = requestedTier;
const modelId = tier === "fast" ? DEFAULT_FAST_MODEL_ID : DEFAULT_DEEP_MODEL_ID;
const runs = Number(process.env.RUNS ?? 1);
const budget = Number(process.env.BUDGET_USD ?? 5);
assert(Number.isSafeInteger(runs) && runs > 0 && Number.isFinite(budget) && budget > 0);
const live = process.env.LIVE === "1";
const cold = process.env.COLD === "1";
const stages: Stage[] = live ? ["inspect", "replay", "edit"] : ["inspect"];
const root = "/tmp/wale";
mkdirSync(root, { recursive: true });
const dir = mkdtempSync(root + "/cache-");
let spent = 0;

async function session(stage: Stage, run: number, policy: PruningPolicy) {
  const tag = { stage, run, policy, modelId, cold };
  const limits =
    stage === "inspect"
      ? computeModelContextLimits(
          modelId,
          DEFAULT_MODEL_CONTEXT_LENGTH,
          DEFAULT_MODEL_MAX_OUTPUT_TOKENS,
        )
      : await getModelContextLimits(modelId);
  const doc = await createDocument({ title: "The coastal train", content: structuredClone(essay) });
  const messages: UIMessage[] = [];
  const requestContexts: Record<string, string> = {};
  const prefix = { previous: [] as string[] };
  let nonce = randomUUID();
  const totals = {
    ...tag,
    requests: 0,
    rewrites: 0,
    reads: 0,
    failedEdits: 0,
    correct: true,
    input: 0,
    output: 0,
    cached: 0,
    written: 0,
    missingCacheReads: 0,
    missingWrites: 0,
    usd: 0,
    promptUsd: 0,
    missingPromptCost: 0,
    firstTextMs: 0,
  };
  for (const [index, prompt] of turns.entries()) {
    const turn = index + 1;
    const id = `user-${turn}`;
    messages.push({ id, role: "user", parts: [{ type: "text", text: prompt }] });
    requestContexts[id] = buildRequestContextSuffix({
      now: new Date(Date.UTC(2026, 0, 1, 12, index)),
    });
    const { revision } = await readDocumentForAssistant(doc.id);
    if (cold) nonce = randomUUID();
    let step = 0;
    const { router, stepInfo } = createTransport(stage, turn, revision, nonce, prefix, () => {
      assert(spent < budget, `Stopped at $${spent.toFixed(5)} before next request`);
    });
    const options = await prepareAssistantCall(
      {
        mode: "chat",
        messages,
        requestContexts,
        document: { id: doc.id },
        model: modelId,
        modelTier: tier,
      },
      { policy, limits, provider: router },
    );
    const started = performance.now();
    let firstTextMs: number | undefined;
    const result = streamText({
      ...options,
      maxRetries: 0,
      onEnd: undefined,
      onChunk({ chunk }) {
        if (chunk.type === "text-delta") firstTextMs ??= Math.round(performance.now() - started);
      },
      onStepEnd(event) {
        const { wire, replayUsage, replayProvider } = stepInfo();
        if (wire.divergence >= 0) totals.rewrites++;
        const usage = stage === "edit" ? (event.usage.raw as Usage | undefined) : replayUsage;
        if (stage !== "inspect") {
          assert(usage && Number.isFinite(usage.cost), "Missing OpenRouter cost. Stopping.");
          spent += usage.cost;
          totals.usd += usage.cost;
          const promptCost = usage.cost_details?.upstream_inference_prompt_cost;
          if (promptCost == null) totals.missingPromptCost++;
          else totals.promptUsd += promptCost;
          totals.input += usage.prompt_tokens;
          totals.output += usage.completion_tokens;
          const details = usage.prompt_tokens_details;
          totals.cached += details?.cached_tokens ?? 0;
          totals.written += details?.cache_write_tokens ?? 0;
          if (details?.cached_tokens == null) totals.missingCacheReads++;
          if (details?.cache_write_tokens == null) totals.missingWrites++;
        }
        const calls = event.toolCalls.map((call) => call.toolName);
        totals.reads += calls.filter((name) => name === "read_document").length;
        totals.failedEdits += event.toolResults.filter(
          (t) => t.toolName === "edit_document" && !(t.output as { ok: boolean }).ok,
        ).length;
        totals.failedEdits += event.content.filter(
          (item) => item.type === "tool-error" && item.toolName === "edit_document",
        ).length;
        totals.requests++;
        appendFileSync(
          dir + "/steps.jsonl",
          JSON.stringify({
            ...tag,
            turn,
            step,
            ...wire,
            calls,
            usage,
            firstTextMs,
            provider: replayProvider ?? event.providerMetadata?.openrouter?.provider,
            elapsedMs: Math.round(performance.now() - started),
          }) + "\n",
        );
        step++;
      },
    });
    let reply: UIMessage | undefined;
    for await (const message of readUIMessageStream({
      stream: result.toUIMessageStream(),
      terminateOnError: true,
      onError(error) {
        throw error;
      },
    }))
      reply = message;
    assert(reply);
    messages.push(reply);
    totals.firstTextMs += firstTextMs ?? 0;
    const actual = await readDocumentForAssistant(doc.id);
    const correct =
      actual.blocks.map((b) => b.text).join("\n") === expectedText(turn) &&
      (turn !== turns.length ||
        (await result.text)
          .toLowerCase()
          .replace(/[^a-z]+/g, " ")
          .trim() === answer);
    if (!correct) totals.correct = false;
    if (stage !== "edit") assert(correct, `Script failed on turn ${turn}`);
  }
  if (stage === "inspect") {
    // Guard against accidentally benchmarking three copies of the same arm.
    const readsReplaced = turns.length - 2;
    const expectedRewrites = {
      current: readsReplaced + 1,
      selective: readsReplaced,
      "append-only": 0,
    };
    assert.equal(totals.rewrites, expectedRewrites[policy], "Unexpected prefix changes");
  }
  totals.firstTextMs = Math.round(totals.firstTextMs / turns.length);
  return totals;
}

export async function main() {
  console.log(`Cache experiment: ${modelId}, ${cold ? "cold turns" : "warm"}, ${dir}`);
  if (live) assert(process.env.OPENROUTER_API_KEY, "LIVE=1 requires OPENROUTER_API_KEY");
  const rows: Awaited<ReturnType<typeof session>>[] = [];
  // Playwright truncates all documents after each test. Give each invocation
  // its own schema so another suite cannot erase a partially billed session.
  const schema = "bench_" + randomUUID().replaceAll("-", "");
  try {
    await assertTestDatabase();
    const sql = getSql();
    await sql`create schema ${sql(schema)}`;
  } finally {
    await closeSql();
  }
  const database = new URL(process.env.DATABASE_URL!);
  database.searchParams.set("options", `-csearch_path=${schema}`);
  process.env.DATABASE_URL = database.href;
  try {
    execFileSync(process.execPath, ["db/migrate.mjs"], { stdio: "inherit" });
    for (const stage of stages) {
      const start = randomInt(policies.length);
      for (let run = 1; run <= (stage === "inspect" ? 1 : runs); run++) {
        const offset = (start + run - 1) % policies.length;
        for (const policy of [...policies.slice(offset), ...policies.slice(0, offset)]) {
          const row = await session(stage, run, policy);
          rows.push(row);
          writeFileSync(dir + "/sessions.json", JSON.stringify(rows, null, 2));
          console.log(
            stage,
            run,
            policy,
            row.correct ? "OK" : "MISMATCH",
            `spent $${spent.toFixed(6)}`,
          );
        }
      }
      const group = rows.filter((r) => r.stage === stage);
      const controls = group.filter((r) => r.policy === "current");
      const baseline = controls.reduce((sum, r) => sum + r.usd, 0);
      const summary = policies.map((policy) => {
        const samples = group.filter((r) => r.policy === policy);
        const passed = samples.filter((r) => r.correct).length;
        const sum = (value: (row: (typeof samples)[number]) => number) =>
          samples.reduce((total, row) => total + value(row), 0);
        const cost = sum((r) => r.usd);
        return {
          policy,
          passed,
          sessions: samples.length,
          requests: sum((r) => r.requests),
          rewrites: sum((r) => r.rewrites),
          reads: sum((r) => r.reads),
          failedEdits: sum((r) => r.failedEdits),
          ...(stage === "inspect"
            ? {}
            : {
                inputUSD: samples.some((r) => r.missingPromptCost)
                  ? "unknown"
                  : (sum((r) => r.promptUsd) / samples.length).toFixed(6),
                // Include failed attempts in spend so a skipped edit cannot win.
                perSuccessUSD: passed ? (cost / passed).toFixed(6) : "n/a",
                avgUSD: (cost / samples.length).toFixed(6),
                delta:
                  baseline && passed === samples.length && controls.every((r) => r.correct)
                    ? (100 * (cost / baseline - 1)).toFixed(1) + "%"
                    : "n/a",
                cache: samples.some((r) => r.missingCacheReads)
                  ? "unknown"
                  : ((100 * sum((r) => r.cached)) / sum((r) => r.input)).toFixed(1) + "%",
                output: sum((r) => r.output),
                writes: samples.some((r) => r.missingWrites) ? "unknown" : sum((r) => r.written),
                ...(stage === "edit"
                  ? { firstTextMs: Math.round(sum((r) => r.firstTextMs) / samples.length) }
                  : {}),
              }),
        };
      });
      console.table(summary);
      writeFileSync(dir + "/" + stage + ".json", JSON.stringify(summary, null, 2));
    }
    if (rows.some((r) => !r.correct)) process.exitCode = 1;
  } finally {
    console.log(`Reported spend: $${spent.toFixed(6)}. Results: ${dir}`);
    const sql = getSql();
    try {
      await sql`drop schema ${sql(schema)} cascade`;
    } finally {
      await closeSql();
    }
  }
}
