import { notFound } from "next/navigation";
import { requirePageAuth } from "@/lib/auth/server";
import {
  isValidDocumentId,
  readDocumentRecord,
} from "@/lib/document/storage";
import { docPath, feedbackPath } from "@/lib/routes";
import {
  isValidShareLinkId,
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
 * Aggregates comments across all isolated reviewers and frozen snapshots so the
 * owner can filter by participant, inspect original frozen context, reply
 * privately to each reviewer, and resolve threads.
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
  const linkParam = getSingleParam(query.link);

  await requirePageAuth(
    feedbackPath(docId, { link: linkParam }),
  );

  if (!isValidDocumentId(docId)) {
    notFound();
  }

  let selectedLinkId: string | null | undefined;
  if (linkParam === "all") {
    selectedLinkId = null;
  } else if (linkParam && isValidShareLinkId(linkParam)) {
    selectedLinkId = linkParam;
  }

  const [payload, record] = await Promise.all([
    readDocumentFeedbackPayload(docId, {
      selectedLinkId,
    }),
    readDocumentRecord(docId),
  ]);
  if (!payload || !record) {
    notFound();
  }

  const backHref = docPath(docId);

  return (
    <FeedbackPageClient
      initialPayload={payload}
      initialDoc={record.value}
      initialRevision={record.revision}
      backHref={backHref}
    />
  );
}
