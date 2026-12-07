export type BlockMetric = {
  id: string;
  top: number;
  bottom: number;
};

export type ScrollMetricsSnapshot = {
  scrollTop: number;
  maxScroll: number;
  blocks: BlockMetric[];
};

/**
 * Measures a scrollable document canvas and the vertical bounds (in scroll
 * content coordinates) of every rendered top-level Plate block (`data-block-id`).
 * Must be called while `container` is laid out and visible.
 */
export function captureScrollMetrics(
  container: HTMLElement,
): ScrollMetricsSnapshot {
  const containerRect = container.getBoundingClientRect();
  const scrollTop = container.scrollTop;
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const blocks: BlockMetric[] = [];
  const seen = new Set<string>();

  const nodes = container.querySelectorAll<HTMLElement>("[data-block-id]");
  for (const el of nodes) {
    const id = el.getAttribute("data-block-id");
    if (!id || seen.has(id)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    seen.add(id);
    blocks.push({
      id,
      top: rect.top - containerRect.top + scrollTop,
      bottom: rect.bottom - containerRect.top + scrollTop,
    });
  }

  return { scrollTop, maxScroll, blocks };
}

type ControlPoint = { src: number; dst: number };

/**
 * Computes a target `scrollTop` that aligns `target` to the same semantic
 * position as `source`.
 *
 * Uses piecewise-linear monotonic interpolation over matched `data-block-id`
 * block edges so shared paragraphs stay aligned even when blocks were edited,
 * inserted, deleted, or reflowed at different widths. Gracefully falls back to
 * proportional scroll ratio when no block IDs match.
 */
export function computeSyncedScrollTop(
  source: ScrollMetricsSnapshot,
  target: ScrollMetricsSnapshot,
): number {
  if (target.maxScroll <= 0) return 0;
  if (source.maxScroll <= 0 || source.scrollTop <= 1) return 0;
  if (source.scrollTop >= source.maxScroll - 1) return target.maxScroll;

  const targetById = new Map<string, BlockMetric>();
  for (const block of target.blocks) {
    targetById.set(block.id, block);
  }

  const points: ControlPoint[] = [{ src: 0, dst: 0 }];
  let lastSrc = 0;
  let lastDst = 0;

  const tryPush = (src: number, dst: number) => {
    if (
      src > lastSrc + 0.5 &&
      src < source.maxScroll - 0.5 &&
      dst >= lastDst &&
      dst < target.maxScroll - 0.5
    ) {
      points.push({ src, dst });
      lastSrc = src;
      lastDst = dst;
    }
  };

  for (const sb of source.blocks) {
    const tb = targetById.get(sb.id);
    if (!tb) continue;
    tryPush(sb.top, tb.top);
    tryPush(sb.bottom, tb.bottom);
  }

  points.push({ src: source.maxScroll, dst: target.maxScroll });

  const y = source.scrollTop;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].src <= y) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = points[lo];
  const b = points[hi];
  const span = b.src - a.src;
  const t = span > 0 ? Math.min(1, Math.max(0, (y - a.src) / span)) : 0;
  const computed = a.dst + t * (b.dst - a.dst);

  return Math.min(target.maxScroll, Math.max(0, computed));
}
