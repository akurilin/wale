import type { FeedbackComment, ShareLinkSummary } from "./types";

const MAX_EXPORT_QUOTE_CHARS = 280;

export type FormatFeedbackExportInput = {
  documentTitle: string;
  comments: FeedbackComment[];
  links: ShareLinkSummary[];
  /** Currently selected snapshot link id, or "all" for cross-snapshot view. */
  selectedLinkId: string | "all";
  /** Target reviewer authorId, or "all" to export all reviewers in scope. */
  authorId: string | "all";
  /** Whether to include resolved threads (defaults to true). */
  includeResolved?: boolean;
};

export type FormatFeedbackExportResult = {
  text: string;
  commentCount: number;
  openCount: number;
  resolvedCount: number;
  replyCount: number;
  reviewerNames: string[];
};

function cleanQuote(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_EXPORT_QUOTE_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_EXPORT_QUOTE_CHARS - 1).trimEnd()}…`;
}

function formatMessageLine(speaker: string, content: string): string {
  const lines = content.trim().split(/\r?\n/);
  if (lines.length === 0) return `${speaker}:`;
  const [first, ...rest] = lines;
  if (rest.length === 0) return `${speaker}: ${first}`;
  return [`${speaker}: ${first}`, ...rest.map((line) => `  ${line}`)].join(
    "\n",
  );
}

function formatCountSummary(total: number, resolved: number): string {
  const unit = total === 1 ? "comment" : "comments";
  if (resolved === 0) return `${total} ${unit}`;
  if (resolved === total) {
    return total === 1 ? "1 comment, resolved" : `${total} ${unit}, all resolved`;
  }
  return `${total} ${unit}, ${resolved} resolved`;
}

function getLinkLabel(link: ShareLinkSummary | undefined): string {
  if (!link) return "";
  return link.label.trim();
}

function compareCommentsInDocumentOrder(
  a: FeedbackComment,
  b: FeedbackComment,
  linkOrderById: Map<string, number>,
): number {
  if (a.shareLinkId !== b.shareLinkId) {
    const orderA = linkOrderById.get(a.shareLinkId) ?? Number.MAX_SAFE_INTEGER;
    const orderB = linkOrderById.get(b.shareLinkId) ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
  }

  const segA = a.anchor.segments[0];
  const segB = b.anchor.segments[0];
  const blockA = segA?.blockIndex ?? Number.MAX_SAFE_INTEGER;
  const blockB = segB?.blockIndex ?? Number.MAX_SAFE_INTEGER;
  if (blockA !== blockB) return blockA - blockB;

  const startA = segA?.start ?? Number.MAX_SAFE_INTEGER;
  const startB = segB?.start ?? Number.MAX_SAFE_INTEGER;
  if (startA !== startB) return startA - startB;

  const timeDiff = a.createdAt.localeCompare(b.createdAt);
  if (timeDiff !== 0) return timeDiff;
  return a.id.localeCompare(b.id);
}

function formatThreadBlock(
  comment: FeedbackComment,
  index: number,
  snapshotLabel?: string,
): string {
  const quote = cleanQuote(comment.quotedText);
  const tags: string[] = [];
  if (snapshotLabel) tags.push(snapshotLabel);
  if (comment.status === "resolved") tags.push("Resolved");
  const tagSuffix = tags.length > 0 ? ` [${tags.join(" · ")}]` : "";

  const heading = quote
    ? `${index}. "${quote}"${tagSuffix}`
    : `${index}. (Comment)${tagSuffix}`;

  const messageLines = comment.messages.map((msg) => {
    const speaker =
      msg.authorType === "owner"
        ? "Me"
        : msg.authorName.trim() || comment.authorName.trim() || "Reviewer";
    return formatMessageLine(speaker, msg.content);
  });

  return [heading, ...messageLines].join("\n");
}

/**
 * Formats review comments and author replies into a clean, paste-ready plain
 * text summary suitable for sharing over text message, Slack, or email.
 * Includes resolved comments by default and sorts threads in document order.
 */
export function formatFeedbackExport({
  documentTitle,
  comments,
  links,
  selectedLinkId,
  authorId,
  includeResolved = true,
}: FormatFeedbackExportInput): FormatFeedbackExportResult {
  const linkById = new Map(links.map((l) => [l.id, l]));

  // Chronological snapshot ordering (oldest -> newest) when exporting across snapshots.
  const chronologicalLinks = [...links].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  const linkOrderById = new Map(
    chronologicalLinks.map((l, idx) => [l.id, idx]),
  );

  const matching = comments
    .filter((c) => {
      if (c.status === "deleted") return false;
      if (selectedLinkId !== "all" && c.shareLinkId !== selectedLinkId) {
        return false;
      }
      if (authorId !== "all" && c.authorId !== authorId) {
        return false;
      }
      if (!includeResolved && c.status === "resolved") {
        return false;
      }
      return true;
    })
    .sort((a, b) => compareCommentsInDocumentOrder(a, b, linkOrderById));

  if (matching.length === 0) {
    return {
      text: "",
      commentCount: 0,
      openCount: 0,
      resolvedCount: 0,
      replyCount: 0,
      reviewerNames: [],
    };
  }

  let openCount = 0;
  let resolvedCount = 0;
  let replyCount = 0;
  const byReviewer = new Map<
    string,
    { authorId: string; authorName: string; comments: FeedbackComment[] }
  >();
  const distinctSnapshots = new Set<string>();

  for (const c of matching) {
    if (c.status === "resolved") resolvedCount += 1;
    else openCount += 1;
    distinctSnapshots.add(c.shareLinkId);

    for (const msg of c.messages) {
      if (msg.authorType === "owner") replyCount += 1;
    }

    const group = byReviewer.get(c.authorId);
    if (!group) {
      byReviewer.set(c.authorId, {
        authorId: c.authorId,
        authorName: c.authorName,
        comments: [c],
      });
    } else {
      group.comments.push(c);
      group.authorName = c.authorName;
    }
  }

  const reviewerGroups = Array.from(byReviewer.values());
  const reviewerNames = reviewerGroups.map((g) => g.authorName);

  const selectedLink =
    selectedLinkId !== "all" ? linkById.get(selectedLinkId) : undefined;
  const selectedLabel = getLinkLabel(selectedLink);
  const showPerThreadSnapshot =
    selectedLinkId === "all" && distinctSnapshots.size > 1;

  const titleLine = selectedLabel
    ? `Feedback on "${documentTitle}" (${selectedLabel})`
    : `Feedback on "${documentTitle}"`;

  const countSummary = formatCountSummary(matching.length, resolvedCount);
  const subtitleLine =
    reviewerGroups.length === 1
      ? `Reviewer: ${reviewerGroups[0].authorName} (${countSummary})`
      : `Reviewers: ${reviewerNames.join(", ")} (${countSummary})`;

  const sections: string[] = [`${titleLine}\n${subtitleLine}`];

  if (reviewerGroups.length === 1) {
    const onlyGroup = reviewerGroups[0];
    const blocks = onlyGroup.comments.map((comment, idx) => {
      const snapLabel = showPerThreadSnapshot
        ? getLinkLabel(linkById.get(comment.shareLinkId)) || undefined
        : undefined;
      return formatThreadBlock(comment, idx + 1, snapLabel);
    });
    sections.push(...blocks);
  } else {
    for (const group of reviewerGroups) {
      const groupResolved = group.comments.filter(
        (c) => c.status === "resolved",
      ).length;
      const groupSummary = formatCountSummary(
        group.comments.length,
        groupResolved,
      );
      const blocks = group.comments.map((comment, idx) => {
        const snapLabel = showPerThreadSnapshot
          ? getLinkLabel(linkById.get(comment.shareLinkId)) || undefined
          : undefined;
        return formatThreadBlock(comment, idx + 1, snapLabel);
      });
      sections.push(
        `--- ${group.authorName} (${groupSummary}) ---\n\n${blocks.join("\n\n")}`,
      );
    }
  }

  return {
    text: sections.join("\n\n"),
    commentCount: matching.length,
    openCount,
    resolvedCount,
    replyCount,
    reviewerNames,
  };
}
