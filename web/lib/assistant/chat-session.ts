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
  /**
   * Frozen per-user-message `[Request context]` blocks keyed by `UIMessage.id`.
   * Replaying the exact context each earlier user turn originally carried keeps
   * multi-turn prefixes byte-identical for provider prompt caching.
   */
  requestContexts?: Record<string, string>;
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

  let requestContexts: Record<string, string> | undefined;
  if (isRecord(raw.requestContexts)) {
    const filtered: Record<string, string> = {};
    for (const [messageId, context] of Object.entries(raw.requestContexts)) {
      if (
        knownIds.has(messageId) &&
        typeof context === "string" &&
        context.length > 0
      ) {
        filtered[messageId] = context;
      }
    }
    if (Object.keys(filtered).length > 0) {
      requestContexts = filtered;
    }
  }

  return requestContexts
    ? { headId, messages, requestContexts }
    : { headId, messages };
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

export const DEFAULT_CHAT_SESSION_ID = "default";
export const DEFAULT_CHAT_SESSION_TITLE = "New chat";
const MAX_DERIVED_TITLE_CHARS = 32;
const REQUEST_CONTEXT_MARKER = "[Request context]";

/**
 * One named conversation tab belonging to a document's assistant pane.
 */
export type PersistedChatThread = {
  id: string;
  title: string;
  customTitle?: boolean;
  /**
   * True once `title` holds a short summary written by the title model, so
   * later message saves stop overwriting it with the derived first-message
   * title and no second title request is made.
   */
  generatedTitle?: boolean;
  createdAt: string;
  updatedAt: string;
  session: PersistedChatSession;
};

/**
 * Multi-session container persisted in Postgres (`documents.messages`).
 * Backwards-compatible with legacy single-session `{ headId, messages }` and `[]` rows.
 */
export type PersistedChatSessions = {
  version: 2;
  activeSessionId: string;
  sessions: PersistedChatThread[];
};

function createSessionId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `s_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

type TextPart = Extract<UIMessage["parts"][number], { type: "text" }>;

/** Joins a message's visible text parts, skipping frozen request-context blocks. */
function getVisibleMessageText(message: UIMessage): string {
  return message.parts
    .filter(
      (part): part is TextPart =>
        part.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text)
    .filter((text) => !text.trimStart().startsWith(REQUEST_CONTEXT_MARKER))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Returns the first user message with text on the active branch and the
 * assistant reply that follows it (`assistantText` is empty when the reply has
 * only tool calls). This opening exchange is what a tab title summarizes.
 */
export function getFirstExchangeText(session: PersistedChatSession): {
  userText: string;
  assistantText: string;
  hasReply: boolean;
} {
  const activeMessages = getActiveSessionMessages(session);
  const userIndex = activeMessages.findIndex(
    (msg) => msg.role === "user" && getVisibleMessageText(msg).length > 0,
  );
  if (userIndex === -1) {
    return { userText: "", assistantText: "", hasReply: false };
  }

  const reply = activeMessages
    .slice(userIndex + 1)
    .find((msg) => msg.role === "assistant");
  return {
    userText: getVisibleMessageText(activeMessages[userIndex]),
    assistantText: reply ? getVisibleMessageText(reply) : "",
    hasReply: Boolean(reply),
  };
}

/**
 * Derives a compact tab label from the first user message in a session,
 * falling back to "New chat" when the session has no user text yet. Shown
 * until the model-generated title (see `generatedTitle`) arrives.
 */
export function deriveChatThreadTitle(session: PersistedChatSession): string {
  const { userText } = getFirstExchangeText(session);
  if (userText.length === 0) return DEFAULT_CHAT_SESSION_TITLE;
  if (userText.length <= MAX_DERIVED_TITLE_CHARS) return userText;
  return `${userText.slice(0, MAX_DERIVED_TITLE_CHARS - 1).trimEnd()}…`;
}

/** Creates a fresh, empty chat thread tab. */
export function createEmptyChatThread(
  id: string = createSessionId(),
  now: string = new Date().toISOString(),
): PersistedChatThread {
  return {
    id,
    title: DEFAULT_CHAT_SESSION_TITLE,
    createdAt: now,
    updatedAt: now,
    session: { headId: null, messages: [] },
  };
}

/** Creates a fresh multi-session container with one empty tab. */
export function createEmptyChatSessions(
  now: string = new Date().toISOString(),
): PersistedChatSessions {
  const thread = createEmptyChatThread(DEFAULT_CHAT_SESSION_ID, now);
  return {
    version: 2,
    activeSessionId: thread.id,
    sessions: [thread],
  };
}

function parseChatThread(raw: unknown, fallbackNow: string): PersistedChatThread | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.trim().length === 0) {
    return null;
  }

  const session = parsePersistedChatSession(raw.session);
  if (!session) return null;

  const customTitle = raw.customTitle === true;
  const rawTitle = typeof raw.title === "string" ? raw.title.trim() : "";
  const title =
    customTitle && rawTitle.length > 0
      ? rawTitle
      : rawTitle.length > 0 && rawTitle !== DEFAULT_CHAT_SESSION_TITLE
        ? rawTitle
        : deriveChatThreadTitle(session);
  const generatedTitle =
    !customTitle && raw.generatedTitle === true && rawTitle.length > 0;

  const createdAt =
    typeof raw.createdAt === "string" && raw.createdAt.length > 0
      ? raw.createdAt
      : fallbackNow;
  const updatedAt =
    typeof raw.updatedAt === "string" && raw.updatedAt.length > 0
      ? raw.updatedAt
      : createdAt;

  return {
    id: raw.id.trim(),
    title,
    ...(customTitle ? { customTitle: true } : {}),
    ...(generatedTitle ? { generatedTitle: true } : {}),
    createdAt,
    updatedAt,
    session,
  };
}

/**
 * Strictly validates an untrusted payload into a `PersistedChatSessions`
 * container. Accepts both v2 multi-session payloads and legacy single-session
 * payloads (`[]` or `{ headId, messages }`). Returns `null` when invalid.
 */
export function parsePersistedChatSessions(
  raw: unknown,
): PersistedChatSessions | null {
  if (raw === null || raw === undefined) {
    return null;
  }

  const fallbackNow = new Date(0).toISOString();

  if (isRecord(raw) && raw.version === 2 && Array.isArray(raw.sessions)) {
    const parsed: PersistedChatThread[] = [];
    const seenIds = new Set<string>();
    for (const item of raw.sessions) {
      const thread = parseChatThread(item, fallbackNow);
      if (!thread) return null;
      if (seenIds.has(thread.id)) continue;
      seenIds.add(thread.id);
      parsed.push(thread);
    }

    if (parsed.length === 0) {
      return createEmptyChatSessions(fallbackNow);
    }

    const activeSessionId =
      typeof raw.activeSessionId === "string" && seenIds.has(raw.activeSessionId)
        ? raw.activeSessionId
        : parsed[0].id;

    return {
      version: 2,
      activeSessionId,
      sessions: parsed,
    };
  }

  const legacy = parsePersistedChatSession(raw);
  if (!legacy) {
    return null;
  }

  const thread: PersistedChatThread = {
    id: DEFAULT_CHAT_SESSION_ID,
    title: deriveChatThreadTitle(legacy),
    createdAt: fallbackNow,
    updatedAt: fallbackNow,
    session: legacy,
  };
  return {
    version: 2,
    activeSessionId: thread.id,
    sessions: [thread],
  };
}

/**
 * Safely normalizes a value loaded from Postgres `documents.messages` into a
 * valid multi-session container, upgrading legacy single-session rows cleanly.
 */
export function normalizePersistedChatSessions(
  raw: unknown,
): PersistedChatSessions {
  return parsePersistedChatSessions(raw) ?? createEmptyChatSessions();
}

/** Returns the active chat thread from a multi-session container. */
export function getActiveChatThread(
  sessions: PersistedChatSessions,
): PersistedChatThread {
  return (
    sessions.sessions.find((s) => s.id === sessions.activeSessionId) ??
    sessions.sessions[0] ??
    createEmptyChatThread(DEFAULT_CHAT_SESSION_ID)
  );
}

/** Returns the active thread's underlying `PersistedChatSession`. */
export function getActiveChatSession(
  sessions: PersistedChatSessions,
): PersistedChatSession {
  return getActiveChatThread(sessions).session;
}

/**
 * Returns the JSON value written into Postgres `documents.messages`.
 * A single empty unnamed tab is stored as `[]` to match the column default.
 */
export function serializeChatSessionsForDb(
  sessions: PersistedChatSessions,
): PersistedChatSessions | [] {
  if (
    sessions.sessions.length === 1 &&
    sessions.sessions[0].session.messages.length === 0 &&
    !sessions.sessions[0].customTitle
  ) {
    return [];
  }
  return sessions;
}
