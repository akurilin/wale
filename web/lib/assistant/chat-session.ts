import type { UIMessage } from "ai";

/**
 * Single node in assistant-ui's `MessageFormatRepository<UIMessage>`.
 * Retaining `parentId` alongside each `UIMessage` preserves both linear chat
 * history and any regenerated response branches across page reloads.
 */
export type ChatSessionItem = {
  parentId: string | null;
  message: UIMessage;
};

/**
 * Canonical per-document AI chat session stored in Postgres (`documents.messages`).
 * Matches the shape produced by `runtime.thread.exportExternalState()` and
 * consumed by `runtime.thread.importExternalState()` in `@assistant-ui/react-ai-sdk`.
 */
export type PersistedChatSession = {
  headId: string | null;
  messages: ChatSessionItem[];
};

export const EMPTY_CHAT_SESSION: PersistedChatSession = {
  headId: null,
  messages: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUIMessageLike(value: unknown): value is UIMessage {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.role === "string" &&
    Array.isArray(value.parts)
  );
}

function isChatSessionItem(value: unknown): value is ChatSessionItem {
  return (
    isRecord(value) &&
    (value.parentId === null || typeof value.parentId === "string") &&
    isUIMessageLike(value.message)
  );
}

/**
 * Strictly validates an untrusted payload (for example, from `PUT /api/files/messages`)
 * and normalizes it into a `PersistedChatSession`. Returns `null` when invalid.
 */
export function parsePersistedChatSession(
  raw: unknown,
): PersistedChatSession | null {
  if (raw === null || raw === undefined) {
    return null;
  }

  // Empty array matches the Postgres default (`'[]'::jsonb`) and represents a cleared session.
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      return { headId: null, messages: [] };
    }

    if (raw.every(isChatSessionItem)) {
      const last = raw.at(-1);
      return {
        headId: last ? last.message.id : null,
        messages: raw.map((item) => ({
          parentId: item.parentId,
          message: item.message,
        })),
      };
    }

    if (raw.every(isUIMessageLike)) {
      let parentId: string | null = null;
      const items: ChatSessionItem[] = raw.map((message) => {
        const item: ChatSessionItem = { parentId, message };
        parentId = message.id;
        return item;
      });
      return {
        headId: parentId,
        messages: items,
      };
    }

    return null;
  }

  if (!isRecord(raw) || !Array.isArray(raw.messages)) {
    return null;
  }

  if (
    raw.headId !== undefined &&
    raw.headId !== null &&
    typeof raw.headId !== "string"
  ) {
    return null;
  }

  if (!raw.messages.every(isChatSessionItem)) {
    return null;
  }

  const messages: ChatSessionItem[] = raw.messages.map((item) => ({
    parentId: item.parentId,
    message: item.message,
  }));

  if (messages.length === 0) {
    return { headId: null, messages: [] };
  }

  const knownIds = new Set(messages.map((item) => item.message.id));
  const headId =
    typeof raw.headId === "string" && knownIds.has(raw.headId)
      ? raw.headId
      : messages[messages.length - 1].message.id;

  return { headId, messages };
}

/**
 * Safely normalizes a value loaded from Postgres `documents.messages` into a
 * valid `PersistedChatSession`, falling back to an empty session if the stored
 * JSON is empty or in an unrecognized legacy format.
 */
export function normalizePersistedChatSession(
  raw: unknown,
): PersistedChatSession {
  return parsePersistedChatSession(raw) ?? { headId: null, messages: [] };
}

/**
 * Walks the active branch from `headId` back to the root and returns the linear
 * `UIMessage[]` list so `useChat` can hydrate immediately on first render with
 * zero flash of the empty welcome screen.
 */
export function getActiveSessionMessages(
  session: PersistedChatSession,
): UIMessage[] {
  if (session.messages.length === 0) {
    return [];
  }

  const byId = new Map<string, ChatSessionItem>();
  for (const item of session.messages) {
    byId.set(item.message.id, item);
  }

  const startId =
    session.headId && byId.has(session.headId)
      ? session.headId
      : session.messages[session.messages.length - 1].message.id;

  const chain: UIMessage[] = [];
  const visited = new Set<string>();
  let currentId: string | null = startId;

  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const item = byId.get(currentId);
    if (!item) break;
    chain.push(item.message);
    currentId = item.parentId;
  }

  return chain.reverse();
}

/** Returns true when the session has at least one persisted message. */
export function hasSessionMessages(session: PersistedChatSession): boolean {
  return session.messages.length > 0;
}

/**
 * Returns the JSON value written into Postgres `documents.messages`.
 * Empty sessions are stored as `[]` to match the table column's default.
 */
export function serializeChatSessionForDb(
  session: PersistedChatSession,
): PersistedChatSession | [] {
  return session.messages.length === 0 ? [] : session;
}
