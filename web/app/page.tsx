import {
  documentExists,
  isValidDocumentId,
  readDocumentValue,
} from "@/lib/document/storage";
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
 * Documents are addressed by their stable random ID (`?doc=<id>`), so renaming
 * a document's title never changes its URL or reloads the editor.
 */
export default async function Home({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  const params = await searchParams;
  const docId = getSingleParam(params.doc);
  const useTempStorage = getSingleParam(params.tmp) === "true";

  if (!docId) {
    return <NoFileSelected useTempStorage={useTempStorage} />;
  }

  if (
    !isValidDocumentId(docId) ||
    !(await documentExists(docId, { temporary: useTempStorage }))
  ) {
    return (
      <NoFileSelected useTempStorage={useTempStorage} autoResolve={false} />
    );
  }

  const initialValue = await readDocumentValue(docId, {
    temporary: useTempStorage,
  });

  return (
    <EditorPageClient
      key={docId}
      docId={docId}
      initialValue={initialValue}
      useTempStorage={useTempStorage}
    />
  );
}
