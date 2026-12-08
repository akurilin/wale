"use client";

export type PageWidthMode = "narrow" | "medium" | "full";

export const PAGE_WIDTH_ORDER: readonly PageWidthMode[] = [
  "narrow",
  "medium",
  "full",
];

export const PAGE_WIDTH_CONFIG: Record<
  PageWidthMode,
  {
    label: string;
    nextLabel: string;
    paperMaxClass: string;
    containerMaxClass: string;
    containerWithRailMaxClass: string;
    canvasBasisClass: string;
    canvasWithRailBasisClass: string;
  }
> = {
  narrow: {
    label: "Narrow",
    nextLabel: "Medium",
    paperMaxClass: "lg:max-w-[720px]",
    containerMaxClass: "lg:max-w-[720px]",
    containerWithRailMaxClass: "lg:max-w-[1020px]",
    // Paper (720px) + horizontal canvas breathing room (80px).
    canvasBasisClass: "lg:basis-[800px]",
    // Paper (720px) + gap (20px) + comment rail (260px) + breathing room (80px).
    canvasWithRailBasisClass: "lg:basis-[1080px]",
  },
  medium: {
    label: "Medium",
    nextLabel: "Full",
    paperMaxClass: "lg:max-w-[960px]",
    containerMaxClass: "lg:max-w-[960px]",
    containerWithRailMaxClass: "lg:max-w-[1260px]",
    // Paper (960px) + horizontal canvas breathing room (80px).
    canvasBasisClass: "lg:basis-[1040px]",
    // Paper (960px) + gap (20px) + comment rail (260px) + breathing room (80px).
    canvasWithRailBasisClass: "lg:basis-[1320px]",
  },
  full: {
    label: "Full",
    nextLabel: "Narrow",
    paperMaxClass: "lg:max-w-none",
    containerMaxClass: "lg:max-w-none",
    containerWithRailMaxClass: "lg:max-w-none",
    // Reserve enough room to keep Full visibly wider than Medium before the
    // assistant sidebar claims surplus width.
    canvasBasisClass: "lg:basis-[1200px]",
    canvasWithRailBasisClass: "lg:basis-[1480px]",
  },
};

// Inner bar width (out of a 16px frame) per mode, so the icon itself shows
// how much of the canvas the page takes up.
const PAGE_WIDTH_ICON_BAR: Record<PageWidthMode, number> = {
  narrow: 4,
  medium: 8,
  full: 12,
};

export function isPageWidthMode(value: unknown): value is PageWidthMode {
  return value === "narrow" || value === "medium" || value === "full";
}

export function getNextPageWidth(current: PageWidthMode): PageWidthMode {
  const nextIndex =
    (PAGE_WIDTH_ORDER.indexOf(current) + 1) % PAGE_WIDTH_ORDER.length;
  return PAGE_WIDTH_ORDER[nextIndex];
}

export function PageWidthIcon({ mode }: { mode: PageWidthMode }) {
  const bar = PAGE_WIDTH_ICON_BAR[mode];
  return (
    <svg viewBox="0 0 16 16" className="size-4" aria-hidden="true">
      <rect
        x="0.75"
        y="2.75"
        width="14.5"
        height="10.5"
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <rect
        x={(16 - bar) / 2}
        y="5"
        width={bar}
        height="6"
        rx="1"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Top-right paper toggle button that cycles page width between Narrow, Medium,
 * and Full. Sits inside the paper's padding so it reads as a property of the
 * page rather than the whole canvas.
 */
export function PageWidthToggle({
  mode,
  onCycle,
  testId = "page-width-toggle",
}: {
  mode: PageWidthMode;
  onCycle: () => void;
  testId?: string;
}) {
  const widthConfig = PAGE_WIDTH_CONFIG[mode];
  return (
    <button
      type="button"
      data-testid={testId}
      data-page-width={mode}
      // Keep the editor's selection/focus when clicking the toggle
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onCycle();
      }}
      title={`Page width: ${widthConfig.label} — click for ${widthConfig.nextLabel}`}
      aria-label={`Page width: ${widthConfig.label}`}
      className="max-lg:hidden absolute top-3 right-3 z-10 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground select-none"
    >
      <PageWidthIcon mode={mode} />
    </button>
  );
}
