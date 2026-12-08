import type { FeedbackComment } from "./types";

const MAX_EXPORT_QUOTE_CHARS = 280;

export type FormatFeedbackExportInput = {
  documentTitle: string;
  comments: FeedbackComment[];
  /** Target reviewer copy ID, or "all" to export all reviewers. */
  copyId: string | "all";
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

function compareCommentsInDocumentOrder(
  a: FeedbackComment,
  b: FeedbackComment,
): number {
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

function formatThreadBlock(comment: FeedbackComment, index: number): string {
  const quote = cleanQuote(comment.quotedText);
  const tagSuffix = comment.status === "resolved" ? " [Resolved]" : "";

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
  copyId,
  includeResolved = true,
}: FormatFeedbackExportInput): FormatFeedbackExportResult {
  const matching = comments
    .filter((c) => {
      if (c.status === "deleted") return false;
      if (copyId !== "all" && c.reviewerCopyId !== copyId) {
        return false;
      }
      if (!includeResolved && c.status === "resolved") {
        return false;
      }
      return true;
    })
    .sort(compareCommentsInDocumentOrder);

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
    { copyId: string; reviewerName: string; comments: FeedbackComment[] }
  >();

  for (const c of matching) {
    if (c.status === "resolved") resolvedCount += 1;
    else openCount += 1;

    for (const msg of c.messages) {
      if (msg.authorType === "owner") replyCount += 1;
    }

    const group = byReviewer.get(c.reviewerCopyId);
    if (!group) {
      byReviewer.set(c.reviewerCopyId, {
        copyId: c.reviewerCopyId,
        reviewerName: c.authorName,
        comments: [c],
      });
    } else {
      group.comments.push(c);
      group.reviewerName = c.authorName;
    }
  }

  const reviewerGroups = Array.from(byReviewer.values());
  const reviewerNames = reviewerGroups.map((g) => g.reviewerName);

  const titleLine = `Feedback on "${documentTitle}"`;
  const countSummary = formatCountSummary(matching.length, resolvedCount);
  const subtitleLine =
    reviewerGroups.length === 1
      ? `Reviewer: ${reviewerGroups[0].reviewerName} (${countSummary})`
      : `Reviewers: ${reviewerNames.join(", ")} (${countSummary})`;

  const sections: string[] = [`${titleLine}\n${subtitleLine}`];

  if (reviewerGroups.length === 1) {
    const onlyGroup = reviewerGroups[0];
    const blocks = onlyGroup.comments.map((comment, idx) =>
      formatThreadBlock(comment, idx + 1),
    );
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
      const blocks = group.comments.map((comment, idx) =>
        formatThreadBlock(comment, idx + 1),
      );
      sections.push(
        `--- ${group.reviewerName} (${groupSummary}) ---\n\n${blocks.join("\n\n")}`,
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
