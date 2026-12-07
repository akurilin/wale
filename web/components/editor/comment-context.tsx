"use client";

import { createContext, useContext } from "react";
import type { DocumentComment } from "@/lib/document/comments";

export type CommentOrigin = "user" | "assistant";

/**
 * Returns who originally created a comment thread based on its opening message.
 * Keeps the thread's visual identity stable across subsequent back-and-forth replies.
 */
export function getCommentOrigin(
  comment: Pick<DocumentComment, "messages">,
): CommentOrigin {
  return comment.messages[0]?.role === "assistant" ? "assistant" : "user";
}

export type CommentInteractionContextValue = {
  commentsInteractive: boolean;
  activeCommentId: string | null;
  hoveredCommentId: string | null;
  openCommentIds: ReadonlySet<string>;
  aiCommentIds: ReadonlySet<string>;
  selectComment: (id: string | null) => void;
  hoverComment: (id: string | null) => void;
  startDraftComment?: () => void;
};

const CommentInteractionContext =
  createContext<CommentInteractionContextValue | null>(null);

export const CommentInteractionProvider = CommentInteractionContext.Provider;

export function useCommentInteraction(): CommentInteractionContextValue | null {
  return useContext(CommentInteractionContext);
}
