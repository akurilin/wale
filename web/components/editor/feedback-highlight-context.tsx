"use client";

import { createContext, useContext } from "react";
import type { ReviewerColorPalette } from "@/lib/share/colors";

export type FeedbackHighlightContextValue = {
  activeId: string | null;
  hoveredId: string | null;
  selectId: (id: string | null) => void;
  hoverId: (id: string | null) => void;
  paletteById: ReadonlyMap<string, ReviewerColorPalette>;
};

const FeedbackHighlightContext =
  createContext<FeedbackHighlightContextValue | null>(null);

export const FeedbackHighlightProvider = FeedbackHighlightContext.Provider;

export function useFeedbackHighlight(): FeedbackHighlightContextValue | null {
  return useContext(FeedbackHighlightContext);
}

/** True when rendering inside a frozen read-only share/feedback snapshot view. */
export function useIsFeedbackSnapshot(): boolean {
  return useContext(FeedbackHighlightContext) !== null;
}
