import { requirePageAuth } from "@/lib/auth/server";
import { listComments } from "@/lib/document/comments";
import {
  isValidDocumentId,
  readDocumentRecord,
} from "@/lib/document/storage";
import { readAppSettings } from "@/lib/settings/storage";
import { resolveDocumentModelTier } from "@/lib/settings/types";
import { countOpenFeedbackForDocument } from "@/lib/share/storage";
import { EditorPageClient } from "./editor-page-client";
import { NoFileSelected } from "./no-file-selected";

type PageSearchParams = Promise<Record<string, string | string[] | undefined>>;

function getSingleParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Server entry point for the editor page.
 * Loads the document record (title + Plate value) and its open inline comments
 * directly from Postgres so the editor and margin bubbles mount immediately.
 */
export default async function Home({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  const params = await searchParams;
  const docId = getSingleParam(params.doc);
  const useTempStorage = getSingleParam(params.tmp) === "true";

  const nextParams = new URLSearchParams();
  if (docId) nextParams.set("doc", docId);
  if (useTempStorage) nextParams.set("tmp", "true");
  const nextPath = nextParams.size > 0 ? `/?${nextParams.toString()}` : "/";
  await requirePageAuth(nextPath);

  if (!docId) {
    return <NoFileSelected useTempStorage={useTempStorage} />;
  }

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
