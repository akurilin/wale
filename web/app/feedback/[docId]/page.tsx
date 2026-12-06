import { notFound } from "next/navigation";
import { requirePageAuth } from "@/lib/auth/server";
import { isValidDocumentId } from "@/lib/document/storage";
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
  const useTempStorage = getSingleParam(query.tmp) === "true";
  const linkParam = getSingleParam(query.link);

  const nextParams = new URLSearchParams();
  if (useTempStorage) nextParams.set("tmp", "true");
  if (linkParam) nextParams.set("link", linkParam);
  const nextPath =
    nextParams.size > 0
      ? `/feedback/${docId}?${nextParams.toString()}`
      : `/feedback/${docId}`;
  await requirePageAuth(nextPath);

  if (!isValidDocumentId(docId)) {
    notFound();
  }

  let selectedLinkId: string | null | undefined;
  if (linkParam === "all") {
    selectedLinkId = null;
  } else if (linkParam && isValidShareLinkId(linkParam)) {
    selectedLinkId = linkParam;
  }

  const payload = await readDocumentFeedbackPayload(docId, {
    temporary: useTempStorage,
    selectedLinkId,
  });
  if (!payload) {
    notFound();
  }

  const backParams = new URLSearchParams({ doc: docId });
  if (useTempStorage) backParams.set("tmp", "true");
  const backHref = `/?${backParams.toString()}`;

  return (
    <FeedbackPageClient
      initialPayload={payload}
      backHref={backHref}
      useTempStorage={useTempStorage}
    />
  );
}
