import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/server";
import { generateSessionTitle } from "@/lib/assistant/session-title";

/** HTTP 502 Bad Gateway, returned when the title model call fails. */
const BAD_GATEWAY = 502;

/**
 * Writes a short (2–4 word) title for an assistant session tab from its
 * opening exchange. Body: `{ userText, assistantText? }`, for example
 * `{ userText: "Is the article's name too long?" }` -> `{ title: "Article name length" }`.
 */
export const POST = withAuth(async (req: Request) => {
  let body: { userText?: unknown; assistantText?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const userText = typeof body.userText === "string" ? body.userText.trim() : "";
  const assistantText =
    typeof body.assistantText === "string" ? body.assistantText.trim() : "";
  if (!userText) {
    return NextResponse.json(
      { error: "userText is required." },
      { status: 400 },
    );
  }

  try {
    const title = await generateSessionTitle({ userText, assistantText });
    return NextResponse.json({ title });
  } catch (error) {
    console.error("Failed to generate session title:", error);
    return NextResponse.json(
      { error: "Failed to generate a title." },
      { status: BAD_GATEWAY },
    );
  }
});
