import { EditorPageClient } from "@/app/editor-page-client";
import { NoFileSelected } from "@/app/no-file-selected";
import { requirePageAuth } from "@/lib/auth/server";
import { listComments } from "@/lib/document/comments";
import {
  isValidDocumentId,
  readDocumentRecord,
} from "@/lib/document/storage";
import { docPath } from "@/lib/routes";
import { readAppSettings } from "@/lib/settings/storage";
import { resolveDocumentModelTier } from "@/lib/settings/types";
import { countOpenFeedbackForDocument } from "@/lib/share/storage";

type DocumentPageSearchParams = Promise<
  Record<string, string | string[] | undefined>
>;

function getSingleParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export const dynamic = "force-dynamic";

/**
 * Server entry point for the document editor page (`/d/[docId]`).
 * Loads the document record (title + Plate value) and its open inline comments
 * directly from Postgres so the editor and margin bubbles mount immediately.
 */
export default async function DocumentEditorPage({
  params,
  searchParams,
}: {
  params: Promise<{ docId: string }>;
  searchParams: DocumentPageSearchParams;
}) {
  const { docId } = await params;
  const query = await searchParams;
  const useTempStorage = getSingleParam(query.tmp) === "true";

  await requirePageAuth(docPath(docId, { tmp: useTempStorage }));

  if (!isValidDocumentId(docId)) {
    return (
      <NoFileSelected useTempStorage={useTempStorage} autoResolve={false} />
    );
  }

  const record = await readDocumentRecord(docId, { temporary: useTempStorage });
  if (!record) {
    return (
      <NoFileSelected useTempStorage={useTempStorage} autoResolve={false} />
    );
  }

  const [initialComments, initialSettings, initialFeedbackCount] =
    await Promise.all([
      listComments(docId, {
        temporary: useTempStorage,
      }),
      readAppSettings({ temporary: useTempStorage }),
      countOpenFeedbackForDocument(docId, { temporary: useTempStorage }),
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
      initialChecklist={record.meta.checklist}
      initialChatSessions={record.chatSessions}
      initialSettings={initialSettings}
      initialModelTier={initialModelTier}
      useTempStorage={useTempStorage}
    />
  );
}
