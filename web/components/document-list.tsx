"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { ListedDocument } from "@/lib/document/storage";
import { getHugoReference } from "@/lib/document/hugo-reference";
import { docPath } from "@/lib/routes";

type DocumentList = {
  docs: ListedDocument[] | null;
  setDocs: Dispatch<SetStateAction<ListedDocument[] | null>>;
  fetchDocs: () => Promise<void>;
};

const DocumentListContext = createContext<DocumentList | null>(null);

// The owner editor needs the same active articles even with the sidebar closed.
// Shared snapshots have no provider and always use the published URL.
export function DocumentListProvider({
  children,
  initialDocs = null,
}: {
  children: ReactNode;
  initialDocs?: ListedDocument[] | null;
}) {
  const [docs, setDocs] = useState(initialDocs);
  const fetchDocs = useCallback(async () => {
    try {
      const res = await fetch("/api/files");
      if (res.ok) setDocs((await res.json()).files);
    } catch {
      // A failed lookup isn't evidence that the target is missing.
    }
  }, []);

  useEffect(() => {
    // Editor routes supply the list with the document so rows appear on first paint.
    if (initialDocs === null) void fetchDocs();
    window.addEventListener("focus", fetchDocs);
    return () => window.removeEventListener("focus", fetchDocs);
  }, [initialDocs, fetchDocs]);

  return (
    <DocumentListContext.Provider value={{ docs, setDocs, fetchDocs }}>
      {children}
    </DocumentListContext.Provider>
  );
}

export function useDocumentList() {
  const list = useContext(DocumentListContext);
  if (!list) throw new Error("Missing document list provider.");
  return list;
}

export function useLinkableArticles() {
  return (
    useContext(DocumentListContext)?.docs?.filter((doc) => doc.hugoSlug) ?? []
  );
}

export function useArticleLink(node: Record<string, unknown> | null) {
  const docs = useContext(DocumentListContext)?.docs;
  const ref = node && getHugoReference(node);
  if (!ref || !docs) return null;
  const matches = docs.filter((doc) => doc.hugoSlug === ref.slug);
  if (matches.length === 1) {
    const target = matches[0];
    return {
      href: docPath(target.id) + ref.anchor,
      label: target.title,
      warning: null,
    };
  }
  const warning = matches.length
    ? `Multiple Wale articles use “${ref.slug}”. Opening the blog link.`
    : `Wale can’t find “${ref.slug}”. It may still exist on your blog.`;
  return {
    href: ref.url,
    label: matches.length ? "Multiple matches" : "Missing in Wale",
    warning,
  };
}
