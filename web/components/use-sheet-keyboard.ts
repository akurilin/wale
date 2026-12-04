import { useLayoutEffect, type RefObject } from "react";

export function useSheetKeyboard(ref: RefObject<HTMLElement | null>, open: boolean) {
  // iOS shrinks the visual viewport when the keyboard opens, while
  // fixed elements still use the full layout viewport.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const sheet = ref.current;
    if (!open || !viewport || !sheet) return;

    const fitKeyboard = () => {
      const bottom = window.innerHeight - viewport.height - viewport.offsetTop;
      sheet.style.bottom = `${Math.max(0, bottom)}px`;
      sheet.style.maxHeight = `min(60dvh, ${viewport.height}px)`;
    };
    fitKeyboard();
    viewport.addEventListener("resize", fitKeyboard);
    viewport.addEventListener("scroll", fitKeyboard);
    return () => {
      viewport.removeEventListener("resize", fitKeyboard);
      viewport.removeEventListener("scroll", fitKeyboard);
      sheet.style.bottom = "";
      sheet.style.maxHeight = "";
    };
  }, [ref, open]);
}
