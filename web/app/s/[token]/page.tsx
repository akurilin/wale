import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getReviewerSession } from "@/lib/share/server";
import {
  listReviewerComments,
  resolveActiveShareLinkByToken,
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
  const link = await resolveActiveShareLinkByToken(token);
  if (!link) {
    notFound();
  }

  const reviewer = await getReviewerSession();
  const initialComments = reviewer
    ? await listReviewerComments(link.id, reviewer.reviewerId)
    : { open: [], resolved: [] };

  return (
    <SharePageClient
      token={token}
      snapshotKey={link.id}
      title={link.snapshotTitle}
      doc={link.snapshotDoc}
      createdAt={link.createdAt}
      initialReviewerName={reviewer?.name ?? null}
      initialOpenComments={initialComments.open}
      initialResolvedComments={initialComments.resolved}
    />
  );
}
