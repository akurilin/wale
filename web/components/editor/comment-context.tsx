"use client";

import { createContext, useContext } from "react";

export type CommentInteractionContextValue = {
  commentsInteractive: boolean;
  activeCommentId: string | null;
  hoveredCommentId: string | null;
  selectComment: (id: string | null) => void;
  hoverComment: (id: string | null) => void;
  startDraftComment: () => void;
};

const CommentInteractionContext =
  createContext<CommentInteractionContextValue | null>(null);

export const CommentInteractionProvider = CommentInteractionContext.Provider;

export function useCommentInteraction(): CommentInteractionContextValue | null {
  return useContext(CommentInteractionContext);
}
