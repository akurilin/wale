import { EditorPageClient } from "@/app/editor-page-client";
import { NoFileSelected } from "@/app/no-file-selected";
import { requirePageAuth } from "@/lib/auth/server";
import { listComments } from "@/lib/document/comments";
import { normalizeHugoMeta } from "@/lib/document/hugo-meta-schema";
import {
  isValidDocumentId,
  readDocumentRecord,
} from "@/lib/document/storage";
import { docPath } from "@/lib/routes";
import { readAppSettings } from "@/lib/settings/storage";
import { resolveDocumentModelTier } from "@/lib/settings/types";
import { countOpenFeedbackForDocument } from "@/lib/share/storage";

export const dynamic = "force-dynamic";

/**
 * Server entry point for the document editor page (`/d/[docId]`).
 * Loads the document record (title + Plate value) and its open inline comments
 * directly from Postgres so the editor and margin bubbles mount immediately.
 */
export default async function DocumentEditorPage({
  params,
}: {
  params: Promise<{ docId: string }>;
}) {
  const { docId } = await params;

  await requirePageAuth(docPath(docId));

  if (!isValidDocumentId(docId)) {
    return (
      <NoFileSelected autoResolve={false} />
    );
  }

  const record = await readDocumentRecord(docId);
  if (!record) {
    return (
      <NoFileSelected autoResolve={false} />
    );
  }

  const [initialComments, initialSettings, initialFeedbackCount] =
    await Promise.all([
      listComments(docId),
      readAppSettings(),
      countOpenFeedbackForDocument(docId),
    ]);

  const initialModelTier = resolveDocumentModelTier(
    record.meta,
    initialSettings,
  );

  return (
    <EditorPageClient
      key={docId}
      docId={docId}
      initialTitle={record.title}
      initialValue={record.value}
      initialRevision={record.revision}
      initialComments={initialComments}
      initialFeedbackCount={initialFeedbackCount}
      initialUsage={record.meta.usage}
      initialLastReplyUsage={record.meta.lastReplyUsage}
      initialChecklist={record.meta.checklist}
      initialHugo={normalizeHugoMeta(record.meta.hugo)}
      initialChatSessions={record.chatSessions}
      initialSettings={initialSettings}
      initialModelTier={initialModelTier}
    />
  );
}
