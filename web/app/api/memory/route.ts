import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readMemoryState, updateMemory } from "@/lib/assistant/memory";
import { withAuth } from "@/lib/auth/server";

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

const updateMemorySchema = z.object({
  action: z.enum(["replace", "undo", "clear"]),
  content: z.string().optional(),
});

/** Returns the current saved workspace memory and whether an undo revision exists. */
export const GET = withAuth(async () => {
  try {
    const memory = await readMemoryState();
    return NextResponse.json(memory, { headers: NO_STORE_HEADERS });
  } catch (err) {
    console.error("[api/memory] Read failed:", err);
    return NextResponse.json(
      { error: "Failed to read memory." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
});

/** Replaces saved memory, undoes the last revision, or permanently clears history. */
export const PUT = withAuth(async (req: NextRequest) => {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, message: "Invalid JSON body." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = updateMemorySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, message: "Invalid memory payload." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const result = await updateMemory(parsed.data, { abortSignal: req.signal });
    const memory = await readMemoryState();
    return NextResponse.json(
      { ok: result.ok, message: result.message, memory },
      { status: result.ok ? 200 : 400, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    console.error("[api/memory] Update failed:", err);
    return NextResponse.json(
      { ok: false, message: "Failed to update memory." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
});
