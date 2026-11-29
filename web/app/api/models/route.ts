import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/server";

/** Public OpenRouter catalog; listing models needs no API key. */
const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

/** The catalog changes slowly, so cache it for an hour between fetches. */
const CATALOG_CACHE_SECONDS = 3600;

/** HTTP 502 Bad Gateway, returned when OpenRouter's catalog can't be fetched. */
const BAD_GATEWAY = 502;

/** OpenRouter variants for its async batch API, which can't stream replies. */
const BATCH_VARIANT_SUFFIX = ":batch";

type OpenRouterModel = {
  id: string;
  name: string;
  supported_parameters?: string[];
};

type OpenRouterModelsResponse = {
  data: OpenRouterModel[];
};

/**
 * Lists the OpenRouter models the assistant can use, for the model picker.
 * Only models that support tool calling are included, because the assistant
 * reads and edits the document through tools. For example, it returns
 * `{ id: "anthropic/claude-haiku-5.5", displayName: "Anthropic: Claude Haiku 5.5" }`.
 */
export const GET = withAuth(async () => {
  try {
    const res = await fetch(OPENROUTER_MODELS_URL, {
      next: { revalidate: CATALOG_CACHE_SECONDS },
    });

    if (!res.ok) {
      return NextResponse.json(
        { error: `OpenRouter returned ${res.status}.` },
        { status: BAD_GATEWAY },
      );
    }

    const body = (await res.json()) as OpenRouterModelsResponse;
    const models = body.data
      .filter(
        (m) =>
          m.supported_parameters?.includes("tools") &&
          !m.id.endsWith(BATCH_VARIANT_SUFFIX),
      )
      .map((m) => ({ id: m.id, displayName: m.name }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));

    return NextResponse.json({ models });
  } catch {
    return NextResponse.json(
      { error: "Failed to fetch models from OpenRouter." },
      { status: BAD_GATEWAY },
    );
  }
});
