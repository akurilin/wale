import assert from "node:assert/strict";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { scriptedResponse } from "./scenario";

const replayTokens = 16;
export type Stage = "inspect" | "replay" | "edit";
export type Usage = {
  cost: number;
  cost_details?: { upstream_inference_prompt_cost?: number };
  prompt_tokens: number;
  completion_tokens: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
};

type WireMessage = { role: string; content: string | { text: string }[] };

// Ignore moving breakpoint markers when comparing the actual message content.
// Count broken prefixes, not predicted hits: only the provider can attest hits.
function inspect(messages: WireMessage[], previous: string[]) {
  const markers = messages.flatMap((m, i) =>
    JSON.stringify(m).includes('"cache_control":') ? [i] : [],
  );
  const lastUser = messages.findLastIndex((m) => m.role === "user");
  const expected = [0, ...(lastUser > 1 ? [lastUser - 1] : []), messages.length - 1];
  assert.deepEqual(markers, expected, "Missing or misplaced cache breakpoints");
  const parts = messages.map((m) =>
    JSON.stringify(m, (key, value) => (key === "cache_control" ? undefined : value)),
  );
  const divergence = previous.findIndex((part, i) => parts[i] !== part);
  return { markers, parts, divergence };
}

// A new transport per turn keeps replay decisions separate from the live
// model. The caller retains only the previous prompt for prefix comparison.
export function createTransport(
  stage: Stage,
  turn: number,
  revision: string,
  documentId: string,
  nonce: string,
  prefix: { previous: string[]; tools?: string },
  checkBudget: () => void,
) {
  let step = 0;
  let replayUsage: Usage | undefined;
  let replayProvider: string | undefined;
  let wire: { markers: number[]; divergence: number; bytes: number };
  const router = createOpenRouter({
    apiKey: stage === "inspect" ? "offline" : process.env.OPENROUTER_API_KEY,
    fetch: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      const outgoing: WireMessage[] = body.messages;
      const { markers, parts, divergence } = inspect(outgoing, prefix.previous);
      prefix.previous = parts;
      prefix.tools ??= JSON.stringify(body.tools);
      assert.equal(JSON.stringify(body.tools), prefix.tools, "Tool schemas changed");
      wire = { markers, divergence, bytes: Buffer.byteLength(JSON.stringify(outgoing)) };
      if (stage !== "inspect") {
        checkBudget();
        // Isolate sessions before any message breakpoint. Rotating per turn
        // approximates expiry while preserving reuse inside a tool loop.
        const system = outgoing[0].content;
        assert(Array.isArray(system));
        system[0].text = `Session ${nonce}\n${system[0].text}`;
        body.provider = { only: ["anthropic"], allow_fallbacks: false };
        if (stage === "replay") {
          body.stream = false;
          delete body.stream_options;
          delete body.reasoning;
          body.tool_choice = "none";
          body.max_tokens = replayTokens;
        }
        const response = await fetch(url, { ...init, body: JSON.stringify(body) });
        if (!response.ok)
          throw new Error(`OpenRouter ${response.status}: ${await response.text()}`);
        if (stage === "edit") return response;
        const result = await response.json();
        if (result.error) throw new Error(JSON.stringify(result.error));
        replayUsage = result.usage;
        replayProvider = result.provider;
      }
      return scriptedResponse(turn, step++, revision, documentId);
    },
  });
  return { router, stepInfo: () => ({ wire, replayUsage, replayProvider }) };
}
