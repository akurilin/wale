import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createTransport, type Usage, type Stage } from "./transport";
import { readUIMessageStream, streamText, type UIMessage } from "ai";
import { assertTestDatabase } from "../../e2e/helpers/database";
import { closeSql, getSql } from "@/lib/db/client";
import { createDocument } from "@/lib/document/storage";
import { readDocumentForAssistant } from "@/lib/document/agent-document";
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

async function session(stage: Stage, run: number) {
  const tag = { stage, run, modelId, cold };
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
    const { router, stepInfo } = createTransport(stage, turn, revision, doc.id, nonce, prefix, () => {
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
      { limits, provider: router, includeMemory: false },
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
    assert.equal(totals.rewrites, 0, "Short sessions must preserve the entire prefix");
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
      for (let run = 1; run <= (stage === "inspect" ? 1 : runs); run++) {
        const row = await session(stage, run);
        rows.push(row);
        writeFileSync(dir + "/sessions.json", JSON.stringify(rows, null, 2));
        console.log(stage, run, row.correct ? "OK" : "MISMATCH", `spent $${spent.toFixed(6)}`);
      }
      const samples = rows.filter((r) => r.stage === stage);
      const passed = samples.filter((r) => r.correct).length;
      const cost = samples.reduce((sum, row) => sum + row.usd, 0);
      console.table(
        samples.map((r) => ({
          run: r.run,
          passed: r.correct,
          requests: r.requests,
          rewrites: r.rewrites,
          reads: r.reads,
          failedEdits: r.failedEdits,
          ...(stage === "inspect"
            ? {}
            : {
                usd: r.usd.toFixed(6),
                inputUSD: r.missingPromptCost ? "unknown" : r.promptUsd.toFixed(6),
                cache: r.missingCacheReads
                  ? "unknown"
                  : ((100 * r.cached) / r.input).toFixed(1) + "%",
                writes: r.missingWrites ? "unknown" : r.written,
                output: r.output,
                firstTextMs: r.firstTextMs,
              }),
        })),
      );
      if (stage !== "inspect" && passed) {
        console.log(`Cost per successful session: $${(cost / passed).toFixed(6)}`);
      }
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
