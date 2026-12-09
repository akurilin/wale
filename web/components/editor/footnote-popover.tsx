"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { flip, offset, shift, useVirtualFloating } from "@platejs/floating";
import { ArrowDown, ArrowUp } from "lucide-react";
import { PathApi, RangeApi, type Point, type TRange, type Value } from "platejs";
import {
  createPlatePlugin,
  PlateLeaf,
  useEditorRef,
  useEditorSelector,
  type PlateLeafProps,
} from "platejs/react";
import {
  editFootnote,
  getFootnoteInsertionPoint,
  getFootnoteText,
  getFootnotes,
  insertFootnote,
  migrateFootnotes,
  type FootnoteMarker,
} from "@/lib/document/footnotes";
import { rangeTouchesPendingHunk } from "@/lib/document/review-hunks";
import { useLinkPopover } from "./link-popover";

const MARKER = "footnoteMarker";
const FootnoteContext = createContext<{
  isOpen: boolean;
  canEdit: boolean;
  open: () => void;
  activateMarker: (marker: FootnoteMarker, button: HTMLButtonElement) => void;
} | null>(null);

export function useFootnotePopover() {
  return useContext(FootnoteContext);
}

type Session = {
  anchor: DOMRect;
  selection: TRange | null;
  value: Value;
} & (
  | { point: Point }
  | { label: string; number: number; initialText: string }
);

export function FootnotePopoverProvider({ children, readOnly }: { children: ReactNode; readOnly: boolean }) {
  const editor = useEditorRef();
  const linkPopover = useLinkPopover();
  const [session, setSession] = useState<Session | null>(null);
  const legacyCount = useEditorSelector(
    (ed) => getFootnotes(ed.children).legacy.labels.size,
    [],
  );
  const returnTo = useRef<HTMLButtonElement>(null);

  const open = useCallback(() => {
    // A shortcut can arrive before Slate has received the browser's caret move.
    const surface = editor.api.toDOMNode(editor);
    const domSelection = surface?.ownerDocument.getSelection();
    const nativeRange = domSelection?.rangeCount && surface?.contains(domSelection.anchorNode) &&
      surface.contains(domSelection.focusNode)
      ? editor.api.toSlateRange(domSelection, { exactMatch: false, suppressThrow: true })
      : null;
    const selection = nativeRange ?? editor.selection;
    if (readOnly || linkPopover?.isOpen || !selection || rangeTouchesPendingHunk(editor, selection)) return;
    const point = getFootnoteInsertionPoint(editor, RangeApi.end(selection));
    if (!point) return;
    const domRange = editor.api.toDOMRange({ anchor: point, focus: point });
    if (!domRange) return;
    setSession({ anchor: domRange.getBoundingClientRect(), point, selection, value: editor.children });
  }, [editor, linkPopover?.isOpen, readOnly]);

  useEffect(() => {
    if (readOnly) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || !event.altKey || event.shiftKey || event.code !== "KeyF") return;
      const surface = editor.api.toDOMNode(editor);
      if (!surface?.contains(event.target as Node)) return;
      event.preventDefault();
      open();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [editor, open, readOnly]);

  function jump(label: string, toDefinition: boolean) {
    const surface = editor.api.toDOMNode(editor);
    const slot = toDefinition ? "footnoteDefinition" : "footnoteReference";
    const selector = toDefinition ? "[data-footnote-definition]" : "[data-footnote-reference]";
    const source = returnTo.current;
    const target = !toDefinition && source?.dataset[slot] === label && surface?.contains(source)
      ? source
      : Array.from(surface?.querySelectorAll<HTMLButtonElement>(selector) ?? [])
          .find((button) => button.dataset[slot] === label);
    setSession(null);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  }

  function activateMarker(marker: FootnoteMarker, button: HTMLButtonElement) {
    if (marker.isDefinition) {
      jump(marker.label, false);
      return;
    }
    returnTo.current = button;
    if (readOnly) {
      jump(marker.label, true);
      return;
    }
    const { definitions, numbers } = getFootnotes(editor.children);
    const definition = definitions.get(marker.label);
    const number = numbers.get(marker.label);
    if (!definition || !number || linkPopover?.isOpen) return;
    setSession({
      anchor: button.getBoundingClientRect(),
      selection: editor.selection,
      value: editor.children,
      label: marker.label,
      number,
      initialText: getFootnoteText(editor.children, definition),
    });
  }

  function close(restore: boolean) {
    setSession(null);
    if (!restore || !session) return;
    if (session.value === editor.children && session.selection) editor.tf.select(session.selection);
    editor.tf.focus();
  }

  function save(text: string) {
    if (readOnly || !session || editor.children !== session.value) return false;
    if ("point" in session) {
      if (session.selection) editor.tf.select(session.selection);
      insertFootnote(editor, session.point, text);
    } else if (session.initialText !== text) {
      const definition = getFootnotes(editor.children).definitions.get(session.label);
      if (!definition) return false;
      editFootnote(editor, definition, text);
    }
    close(false);
    editor.tf.focus();
    return true;
  }

  return (
    <FootnoteContext.Provider value={{ isOpen: session !== null, canEdit: !readOnly, open, activateMarker }}>
      {!readOnly && legacyCount > 0 && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#D8E6F2] bg-[#F8FBFE] px-3 py-2 text-xs text-[#54687B]">
          <span>Found {legacyCount} older {legacyCount === 1 ? "footnote" : "footnotes"}. Link and renumber them in reading order.</span>
          <button
            type="button"
            className="rounded-md bg-[#0E7A5E] px-3 py-1.5 font-medium text-white hover:bg-[#095C47]"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              migrateFootnotes(editor);
              editor.tf.focus();
            }}
          >
            Upgrade footnotes
          </button>
        </div>
      )}
      {children}
      {!readOnly && session && (
        <FootnoteForm
          key={"label" in session ? session.label : "new"}
          session={session}
          onClose={close}
          onSave={save}
          onGoTo={"label" in session ? () => jump(session.label, true) : undefined}
        />
      )}
    </FootnoteContext.Provider>
  );
}

function FootnoteForm({ session, onClose, onSave, onGoTo }: {
  session: Session;
  onClose: (restore: boolean) => void;
  onSave: (text: string) => boolean;
  onGoTo?: () => void;
}) {
  const title = "label" in session ? `Edit footnote ${session.number}` : "Add footnote";
  const upgrade = "point" in session && getFootnotes(session.value).legacy.labels.size > 0;
  const [text, setText] = useState("initialText" in session ? session.initialText : "");
  const [error, setError] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const floating = useVirtualFloating({
    open: true,
    placement: "bottom-start",
    getBoundingClientRect: () => session.anchor,
    middleware: [offset(8), flip({ padding: 12 }), shift({ padding: 12 })],
  });

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (!form.current?.contains(event.target as Node)) onClose(false);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [onClose]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (text.trim() && !onSave(text.trim())) setError(true);
  }

  return (
    <form
      ref={(node) => {
        form.current = node;
        floating.refs.setFloating(node);
      }}
      style={floating.style}
      role="dialog"
      aria-label={title}
      data-testid="footnote-popover"
      className="z-50 flex w-80 max-w-[calc(100vw-24px)] flex-col gap-2.5 rounded-xl border border-[#D8E6F2] bg-white p-3 shadow-lg"
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }
      }}
    >
      <label className="flex flex-col gap-1.5 text-xs font-medium text-[#54687B]">
        {title}
        <textarea
          ref={input}
          rows={3}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Write a footnote…"
          className="w-full resize-y rounded-lg border border-[#D6E4F0] bg-[#F8FBFE] px-2.5 py-2 text-sm font-normal text-[#1B2838] outline-none focus:border-[#129472] focus:bg-white focus:ring-2 focus:ring-[#129472]/15"
        />
      </label>
      {upgrade && <p className="text-xs text-[#54687B]">Adding this note will also link and renumber the older footnotes.</p>}
      {error && <p role="alert" className="text-xs text-[#A83353]">The document changed. Reopen the footnote to try again.</p>}
      <div className="flex items-center gap-1">
        {onGoTo && (
          <button type="button" onClick={onGoTo} className="flex items-center gap-1 rounded-md px-1.5 py-1.5 text-xs text-[#0E7A5E] hover:bg-[#E9F7F2]">
            <ArrowDown className="size-3" /> Go to footnote
          </button>
        )}
        <button type="button" onClick={() => onClose(true)} className="ml-auto rounded-md px-2.5 py-1.5 text-xs text-[#54687B] hover:bg-[#F2F6FB]">Cancel</button>
        <button type="submit" disabled={!text.trim() || error} className="rounded-md bg-[#0E7A5E] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#095C47] disabled:opacity-50">
          {onGoTo ? "Save" : upgrade ? "Upgrade and add" : "Add footnote"}
        </button>
      </div>
    </form>
  );
}

function FootnoteLeaf(props: PlateLeafProps) {
  const popover = useFootnotePopover();
  const marker = props.leaf[MARKER] as FootnoteMarker;
  const number = useEditorSelector((editor) => getFootnotes(editor.children).numbers.get(marker.label), [marker]);
  const editingMarker = useEditorSelector((editor) => {
    const point = editor.selection?.anchor;
    return editor.api.isFocused() && editor.api.isCollapsed() && point &&
      PathApi.equals(point.path, marker.path) && point.offset > marker.start && point.offset < marker.end;
  }, [marker]);
  if (!popover || !number || (popover.canEdit && editingMarker && !popover.isOpen)) return <PlateLeaf {...props} />;

  // Keep the Markdown text mounted for Slate selection and clipboard mapping.
  // Only the first slice paints the button if another decoration splits it.
  const isFirstSlice = (props.leafPosition?.start ?? 0) === marker.start;
  const attributes = marker.isDefinition ? { "data-footnote-definition": marker.label } : { "data-footnote-reference": marker.label };
  return (
    <PlateLeaf {...props} className="relative">
      <span className="sr-only" aria-hidden="true">{props.children}</span>
      {isFirstSlice && (
        <button
          {...attributes}
          type="button"
          contentEditable={false}
          aria-label={marker.isDefinition ? `Back to footnote ${number} reference` : `Footnote ${number}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            popover.activateMarker(marker, event.currentTarget);
          }}
          className={marker.isDefinition
            ? "inline-flex items-center gap-1 rounded px-0.5 align-baseline text-xs font-semibold text-[#0E7A5E] hover:bg-[#E9F7F2]"
            : "rounded px-0.5 align-super text-[0.68em] leading-none font-semibold text-[#0E7A5E] hover:bg-[#E9F7F2]"}
        >
          {number}{marker.isDefinition && <ArrowUp aria-hidden="true" className="size-3" />}
        </button>
      )}
    </PlateLeaf>
  );
}

export const FootnotePlugin = createPlatePlugin({
  key: MARKER,
  node: { isLeaf: true, isDecoration: true },
  decorate: ({ editor, entry: [node, path] }) => {
    if (path.length !== 1) return [];
    return (getFootnotes(editor.children).markers.get(node as Value[number]) ?? []).map((marker) => ({
      anchor: { path: marker.path, offset: marker.start },
      focus: { path: marker.path, offset: marker.end },
      [MARKER]: marker,
    }));
  },
}).withComponent(FootnoteLeaf);
