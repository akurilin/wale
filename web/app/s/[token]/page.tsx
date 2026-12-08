import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getReviewerSession } from "@/lib/share/server";
import {
  listReviewerComments,
  resolveReviewerShareView,
} from "@/lib/share/storage";
import { SharePageClient } from "./share-page-client";

/**
 * Generic metadata so Slack/iMessage/social link unfurls never expose the
 * document title or excerpt.
 */
export const metadata: Metadata = {
  title: "Shared draft — Wale",
  description: "Read-only draft shared for private feedback.",
  robots: {
    index: false,
    follow: false,
  },
};

export const dynamic = "force-dynamic";

export default async function ShareReviewPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const reviewer = await getReviewerSession();
  const view = await resolveReviewerShareView(token, reviewer?.reviewerId);
  if (!view) {
    notFound();
  }

  const initialComments = view.copyId
    ? await listReviewerComments(view.copyId)
    : { open: [], resolved: [] };

  return (
    <SharePageClient
      token={token}
      linkId={view.linkId}
      snapshotKey={`${view.copyId ?? view.linkId}:${view.revision}`}
      title={view.title}
      doc={view.doc}
      revision={view.revision}
      initialLockedAt={view.lockedAt}
      initialReviewerName={view.reviewerName}
      suggestedReviewerName={view.reviewerName ?? reviewer?.name ?? ""}
      initialOpenComments={initialComments.open}
      initialResolvedComments={initialComments.resolved}
    />
  );
}
