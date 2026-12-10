"use client";

import {
  createContext,
  type FormEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { flip, offset, shift, useVirtualFloating } from "@platejs/floating";
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  Pencil,
  Unlink,
} from "lucide-react";
import { RangeApi, type TRange } from "platejs";
import {
  useReadOnly,
  useEditorId,
  useEditorRef,
  useEditorSelector,
  useEventEditorValue,
} from "platejs/react";
import {
  formatDisplayUrl,
  getLinkAbove,
  normalizeLinkUrl,
  unwrapLink,
  upsertLink,
} from "@/lib/document/link-utils";
import { getHugoReference, parseHugoReference } from "@/lib/document/hugo-reference";
import { useArticleLink, useLinkableArticles } from "../document-list";
import { rangeTouchesPendingHunk } from "@/lib/document/review-hunks";

type LinkPopoverContextValue = {
  isOpen: boolean;
  openLinkPopover: () => void;
  closeLinkPopover: () => void;
};

const LinkPopoverContext = createContext<LinkPopoverContextValue | null>(null);

export function useLinkPopover(): LinkPopoverContextValue | null {
  return useContext(LinkPopoverContext);
}

type SavedLinkSession = {
  range: TRange;
  isEditingExisting: boolean;
  initialUrl: string;
  initialText: string;
  anchorRect: DOMRect;
};

function getRangeRect(
  editor: ReturnType<typeof useEditorRef>,
  range: TRange | null,
): DOMRect {
  if (range) {
    const linkEntry = getLinkAbove(editor, range);
    if (linkEntry) {
      const el = editor.api.toDOMNode(linkEntry[0]);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) return rect;
      }
    }

    try {
      const domRange = editor.api.toDOMRange(range);
      if (domRange) {
        const rect = domRange.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) return rect;
        const firstClientRect = domRange.getClientRects()[0];
        if (firstClientRect) return firstClientRect;
      }
    } catch {
      // Fall back to DOM selection / editor bounds
    }
  }

  const domSelection =
    typeof window !== "undefined" ? window.getSelection() : null;
  if (domSelection && domSelection.rangeCount > 0) {
    const rect = domSelection.getRangeAt(0).getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) return rect;
  }

  const editorEl = editor.api.toDOMNode(editor);
  if (editorEl) {
    const rect = editorEl.getBoundingClientRect();
    return new DOMRect(rect.left + 40, rect.top + 40, 0, 20);
  }

  return new DOMRect(120, 120, 0, 20);
}

export function LinkPopoverProvider({ children }: { children: ReactNode }) {
  const editor = useEditorRef();
  const readOnly = useReadOnly();
  const [session, setSession] = useState<SavedLinkSession | null>(null);

  const openLinkPopover = useCallback(() => {
    if (editor.dom.readOnly) return;
    const selection = editor.selection;
    if (!selection || rangeTouchesPendingHunk(editor, selection)) return;

    const clonedRange: TRange = {
      anchor: {
        path: [...selection.anchor.path],
        offset: selection.anchor.offset,
      },
      focus: {
        path: [...selection.focus.path],
        offset: selection.focus.offset,
      },
    };

    const existing = getLinkAbove(editor, clonedRange);
    const initialUrl = existing ? getHugoReference(existing[0])?.shortcode ?? existing[0].url : "";
    const initialText = existing
      ? editor.api.string(existing[1])
      : RangeApi.isCollapsed(clonedRange)
        ? ""
        : editor.api.string(clonedRange);

    const anchorRect = getRangeRect(editor, clonedRange);

    setSession({
      range: clonedRange,
      isEditingExisting: Boolean(existing),
      initialUrl,
      initialText,
      anchorRect,
    });
  }, [editor]);

  const closeLinkPopover = useCallback(
    (restoreSelection = true) => {
      setSession((prev) => {
        if (prev && restoreSelection) {
          queueMicrotask(() => {
            try {
              editor.tf.select(prev.range);
              editor.tf.focus();
            } catch {
              editor.tf.focus();
            }
          });
        }
        return null;
      });
    },
    [editor],
  );

  // Global Cmd+K / Ctrl+K shortcut when focus is inside the editor
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const hasPrimaryMod = event.metaKey || event.ctrlKey;
      if (
        !hasPrimaryMod ||
        (event.metaKey && event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }

      if (event.key.toLowerCase() !== "k") return;

      const editorEl = editor.api.toDOMNode(editor);
      if (!editorEl) return;

      const target = event.target as Node | null;
      const activeEl = document.activeElement;
      const isInEditor =
        (target && editorEl.contains(target)) ||
        (activeEl && editorEl.contains(activeEl));

      if (!isInEditor) return;

      event.preventDefault();
      event.stopPropagation();
      openLinkPopover();
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [editor, openLinkPopover]);

  const contextValue = useMemo<LinkPopoverContextValue>(
    () => ({
      isOpen: session !== null,
      openLinkPopover,
      closeLinkPopover: () => closeLinkPopover(true),
    }),
    [session, openLinkPopover, closeLinkPopover],
  );

  return (
    <LinkPopoverContext.Provider value={contextValue}>
      {children}
      {readOnly ? null : session ? (
        <LinkEditPopover
          session={session}
          onClose={(restore) => closeLinkPopover(restore)}
        />
      ) : (
        <LinkPreviewBar onEdit={openLinkPopover} />
      )}
    </LinkPopoverContext.Provider>
  );
}

function LinkEditPopover({
  session,
  onClose,
}: {
  session: SavedLinkSession;
  onClose: (restoreSelection: boolean) => void;
}) {
  const editor = useEditorRef();
  const articles = useLinkableArticles();
  const suggestionsId = useId();
  const [urlInput, setUrlInput] = useState(session.initialUrl);
  const [textInput, setTextInput] = useState(session.initialText);
  const [error, setError] = useState<string | null>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const floating = useVirtualFloating({
    open: true,
    placement: "bottom-start",
    getBoundingClientRect: () => session.anchorRect,
    middleware: [offset(8), flip({ padding: 12 }), shift({ padding: 12 })],
  });

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      urlInputRef.current?.focus();
      urlInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  // Dismiss on outside click or Escape
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        onClose(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
      }
    };

    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmedUrl = urlInput.trim();

    if (!trimmedUrl) {
      if (session.isEditingExisting) {
        unwrapLink(editor, session.range);
        editor.tf.focus();
        onClose(false);
        return;
      }
      setError("Enter a URL");
      return;
    }

    const reference = parseHugoReference(trimmedUrl);
    const normalized = reference?.url ?? normalizeLinkUrl(trimmedUrl);
    if (!normalized) {
      setError("Choose an article or enter a valid URL.");
      return;
    }

    const applied = upsertLink(editor, {
      url: normalized,
      hugoReference: reference && { url: reference.url, shortcode: reference.shortcode },
      text: textInput || (reference && articles.find(doc => doc.hugoSlug === reference.slug)?.title) || undefined,
      at: session.range,
    });

    if (!applied) {
      setError("Could not apply link");
      return;
    }

    editor.tf.focus();
    onClose(false);
  };

  const handleUnlink = () => {
    unwrapLink(editor, session.range);
    editor.tf.focus();
    onClose(false);
  };

  return (
    <div
      ref={(node) => {
        containerRef.current = node;
        floating.refs.setFloating(node);
      }}
      style={floating.style}
      data-testid="link-popover"
      role="dialog"
      aria-label={session.isEditingExisting ? "Edit link" : "Add link"}
      className="z-50 w-80 rounded-xl border border-[#D8E6F2] bg-white/98 p-3 shadow-lg backdrop-blur"
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-2.5">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-[#607285]">Link</span>
          <div className="relative flex items-center">
            <Link2 className="pointer-events-none absolute left-2.5 size-3.5 text-[#7A90A6]" />
            <input
              ref={urlInputRef}
              type="text"
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (error) setError(null);
              }}
              list={suggestionsId}
              placeholder="Search articles or paste a link…"
              data-testid="link-url-input"
              className="h-8 w-full rounded-lg border border-[#D6E4F0] bg-[#F8FBFE] pr-2.5 pl-8 text-xs text-[#1B2838] outline-none placeholder:text-[#98ABC0] focus:border-[#129472] focus:bg-white focus:ring-2 focus:ring-[#129472]/15"
            />
            <datalist id={suggestionsId}>
              {articles.map(doc => (
                <option key={doc.id} value={`{{< ref "${doc.hugoSlug}" >}}`} label={doc.title} />
              ))}
            </datalist>
          </div>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-[#607285]">Text</span>
          <input
            type="text"
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            placeholder="Optional display text"
            data-testid="link-text-input"
            className="h-8 w-full rounded-lg border border-[#D6E4F0] bg-[#F8FBFE] px-2.5 text-xs text-[#1B2838] outline-none placeholder:text-[#98ABC0] focus:border-[#129472] focus:bg-white focus:ring-2 focus:ring-[#129472]/15"
          />
        </label>

        {error && (
          <p className="text-[11px] text-[#D44466]" role="alert">
            {error}
          </p>
        )}

        <div className="flex items-center justify-between pt-0.5">
          {session.isEditingExisting ? (
            <button
              type="button"
              onClick={handleUnlink}
              data-testid="link-remove-button"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-[#A83353] transition-colors hover:bg-[#FDEBF0]"
            >
              <Unlink className="size-3.5" />
              <span>Remove</span>
            </button>
          ) : (
            <span className="text-[11px] text-[#8DA2B7]">Enter to apply</span>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onClose(true)}
              className="h-7 rounded-md px-2.5 text-xs font-medium text-[#54687B] transition-colors hover:bg-[#F2F6FB]"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="link-apply-button"
              className="h-7 rounded-md bg-[#129472] px-3 text-xs font-medium text-white transition-colors hover:bg-[#0E7A5E]"
            >
              Apply
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

/**
 * Quiet Google Docs / Notion-style pill shown when the collapsed cursor is
 * inside an existing hyperlink: Open, Edit, Copy, and Unlink.
 */
function LinkPreviewBar({ onEdit }: { onEdit: () => void }) {
  const editor = useEditorRef();
  const editorId = useEditorId();
  const focusedEditorId = useEventEditorValue("focus");
  const focused = focusedEditorId === editorId;
  const [copied, setCopied] = useState(false);

  const activeLink = useEditorSelector((ed) => {
    if (!ed.selection || !ed.api.isCollapsed()) return null;
    const entry = getLinkAbove(ed, ed.selection);
    if (!entry) return null;
    return { node: entry[0], path: entry[1], url: entry[0].url };
  }, []);

  const article = useArticleLink(activeLink?.node ?? null);
  const isVisible = Boolean(focused && activeLink);

  const floating = useVirtualFloating({
    open: isVisible,
    placement: "bottom-start",
    getBoundingClientRect: () => {
      if (activeLink) {
        const el = editor.api.toDOMNode(activeLink.node);
        if (el) {
          return el.getBoundingClientRect();
        }
      }
      return new DOMRect(0, 0, 0, 0);
    },
    middleware: [offset(8), flip({ padding: 12 }), shift({ padding: 12 })],
  });

  useEffect(() => {
    setCopied(false);
  }, [activeLink?.url]);

  if (!isVisible || !activeLink) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeLink.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleUnlink = () => {
    unwrapLink(editor, activeLink.path);
    editor.tf.focus();
  };

  return (
    <div
      ref={floating.refs.setFloating}
      style={floating.style}
      data-testid="link-preview-bar"
      className="z-50 flex max-w-sm items-center gap-1 rounded-lg border border-[#D8E6F2] bg-white/95 px-2 py-1 shadow-md backdrop-blur"
    >
      <a
        href={article?.href ?? activeLink.url}
        target="_blank"
        rel="noopener noreferrer"
        title={article?.warning ?? activeLink.url}
        className="flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-xs font-medium text-[#0E7A5E] transition-colors hover:bg-[#EEF7F4]"
      >
        <span className={article?.warning ? "text-[#B8334F]" : "truncate max-w-[200px]"}>
          {article?.label ?? formatDisplayUrl(activeLink.url)}
        </span>
        <ExternalLink className="size-3 shrink-0 opacity-75" />
      </a>

      <div className="mx-0.5 h-3.5 w-px bg-[#E1EBF4]" />

      <button
        type="button"
        title="Edit link (⌘K)"
        aria-label="Edit link"
        onMouseDown={(e) => {
          e.preventDefault();
          onEdit();
        }}
        className="flex size-6 items-center justify-center rounded-md text-[#54687B] transition-colors hover:bg-[#F2F6FB] hover:text-[#1B2838]"
      >
        <Pencil className="size-3.5" />
      </button>

      <button
        type="button"
        title={copied ? "Copied!" : "Copy link"}
        aria-label="Copy link"
        onMouseDown={(e) => {
          e.preventDefault();
          void handleCopy();
        }}
        className="flex size-6 items-center justify-center rounded-md text-[#54687B] transition-colors hover:bg-[#F2F6FB] hover:text-[#1B2838]"
      >
        {copied ? (
          <Check className="size-3.5 text-[#129472]" />
        ) : (
          <Copy className="size-3.5" />
        )}
      </button>

      <button
        type="button"
        title="Remove link"
        aria-label="Remove link"
        onMouseDown={(e) => {
          e.preventDefault();
          handleUnlink();
        }}
        className="flex size-6 items-center justify-center rounded-md text-[#54687B] transition-colors hover:bg-[#FDEBF0] hover:text-[#A83353]"
      >
        <Unlink className="size-3.5" />
      </button>
    </div>
  );
}
