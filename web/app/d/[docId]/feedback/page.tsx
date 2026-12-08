import { notFound } from "next/navigation";
import { requirePageAuth } from "@/lib/auth/server";
import {
  isValidDocumentId,
  readDocumentRecord,
} from "@/lib/document/storage";
import { docPath, feedbackPath } from "@/lib/routes";
import {
  isValidReviewerCopyId,
  readDocumentFeedbackPayload,
} from "@/lib/share/storage";
import { FeedbackPageClient } from "./feedback-page-client";

type FeedbackSearchParams = Promise<
  Record<string, string | string[] | undefined>
>;

function getSingleParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export const dynamic = "force-dynamic";

/**
 * Dedicated owner-only feedback review page for a specific article.
 * Aggregates comments across all isolated reviewer copies so the owner can
 * inspect each reviewer's locked snapshot, reply privately, and resolve threads.
 */
export default async function DocumentFeedbackPage({
  params,
  searchParams,
}: {
  params: Promise<{ docId: string }>;
  searchParams: FeedbackSearchParams;
}) {
  const { docId } = await params;
  const query = await searchParams;
  const reviewerParam = getSingleParam(query.reviewer);

  await requirePageAuth(
    feedbackPath(docId, { reviewer: reviewerParam }),
  );

  if (!isValidDocumentId(docId)) {
    notFound();
  }

  let selectedCopyId: string | null | undefined;
  if (reviewerParam === "all") {
    selectedCopyId = null;
  } else if (reviewerParam && isValidReviewerCopyId(reviewerParam)) {
    selectedCopyId = reviewerParam;
  }

  const [payload, record] = await Promise.all([
    readDocumentFeedbackPayload(docId, {
      selectedCopyId,
    }),
    readDocumentRecord(docId),
  ]);
  if (!payload || !record) {
    notFound();
  }

  const backHref = docPath(docId);
  const initialSelectedReviewerId: string | "all" =
    reviewerParam === "all"
      ? "all"
      : reviewerParam && payload.reviewers.some((r) => r.id === reviewerParam)
        ? reviewerParam
        : payload.reviewers.length === 0 || payload.sharedRevision
          ? "all"
          : (payload.selectedSnapshot?.id ?? payload.reviewers[0]?.id ?? "all");

  return (
    <FeedbackPageClient
      initialPayload={payload}
      initialSelectedReviewerId={initialSelectedReviewerId}
      initialDoc={record.value}
      initialRevision={record.revision}
      backHref={backHref}
    />
  );
}
