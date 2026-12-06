import {
  getActiveChatSession,
  parsePersistedChatSessions,
} from "@/lib/assistant/chat-session";
import { withAuth } from "@/lib/auth/server";
import { DocumentNotFoundError } from "@/lib/document/errors";
import {
  clearDocumentChatSession,
  isValidDocumentId,
  readDocumentChatSessions,
  writeDocumentChatSessions,
} from "@/lib/document/storage";
import { NextResponse } from "next/server";

const INVALID_ID = NextResponse.json(
  { error: "Invalid document id." },
  { status: 400 },
);

/** Returns the persisted AI chat sessions (and active session) for a document. */
export const GET = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const useTempStorage = searchParams.get("tmp") === "true";

  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  try {
    const sessions = await readDocumentChatSessions(id, {
      temporary: useTempStorage,
    });
    return NextResponse.json(
      { sessions, session: getActiveChatSession(sessions) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { error: "Failed to read chat session." },
      { status: 500 },
    );
  }
});

/** Persists the AI chat sessions for a document (accepts v2 multi-session or legacy payloads). */
export const PUT = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const useTempStorage = searchParams.get("tmp") === "true";

  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  let body: { sessions?: unknown; session?: unknown; messages?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const rawPayload =
    body.sessions !== undefined
      ? body.sessions
      : body.session !== undefined
        ? body.session
        : body.messages;
  const sessions = parsePersistedChatSessions(rawPayload);
  if (!sessions) {
    return NextResponse.json(
      { error: "Invalid chat session payload." },
      { status: 400 },
    );
  }

  try {
    await writeDocumentChatSessions(id, sessions, {
      temporary: useTempStorage,
    });
    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { error: "Failed to write chat session." },
      { status: 500 },
    );
  }
});

/** Resets all AI chat sessions for a document in Postgres back to an empty state. */
export const DELETE = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const useTempStorage = searchParams.get("tmp") === "true";

  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  try {
    await clearDocumentChatSession(id, {
      temporary: useTempStorage,
    });
    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { error: "Failed to reset chat session." },
      { status: 500 },
    );
  }
});
