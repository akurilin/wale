import {
  KEYS,
  PathApi,
  PointApi,
  TextApi,
  type Point,
  type SlateEditor,
  type TElement,
  type Value,
} from "platejs";
import { getLinkAbove } from "./link-utils";
import { parseMarkdownToPlate } from "./markdown-to-plate";
import type { PlateValue } from "./plate-doc";
import { getNodeText } from "./plate-text";
import { plateDocToMarkdown } from "./plate-to-markdown";

const REFERENCE = /\[\^([^\]\s]+)\]/g;
const DEFINITION = /^\[\^([^\]\s]+)\]:[ \t]?/;
const FOOTNOTES_HEADING = "Footnotes";
const NOTES_HEADING = /^(?:footnotes|notes)$/i;

export type FootnoteMarker = {
  label: string;
  path: number[];
  start: number;
  end: number;
  isDefinition: boolean;
};

type Definition = { label: string; marker: FootnoteMarker; end: number };

const indexes = new WeakMap<Value, ReturnType<typeof indexFootnotes>>();

function isContinuation(block: TElement): boolean {
  const indent = typeof block.indent === "number" ? block.indent : 0;
  return indent > (block.listStyleType ? 1 : 0);
}

function indexFootnotes(value: Value) {
  const definitions = new Map<string, Definition>();
  const firstReferences = new Map<string, Point>();
  const numbers = new Map<string, number>();
  const markers = new Map<TElement, FootnoteMarker[]>();
  const noteBlocks = new Set<number>();

  for (let i = 0; i < value.length; i++) {
    const block = value[i];
    const first = block.children[0];
    const match = block.type === KEYS.p && !block.listStyleType &&
      TextApi.isText(first) && !first.code && DEFINITION.exec(first.text);
    if (match) {
      const label = match[1].toUpperCase();
      const marker = {
        label,
        path: [i, 0],
        start: 0,
        end: match[0].trimEnd().length,
        isDefinition: true,
      };
      let end = i + 1;
      while (end < value.length && isContinuation(value[end])) end++;
      if (!definitions.has(label)) definitions.set(label, { label: match[1], marker, end });
      markers.set(block, [marker]);
      for (let index = i; index < end; index++) noteBlocks.add(index);
      i = end - 1;
      continue;
    }

    if (block.type === "code_block") continue;
    block.children.forEach((leaf, leafIndex) => {
      if (!TextApi.isText(leaf) || leaf.code || !leaf.text.includes("[^")) return;
      for (const match of leaf.text.matchAll(REFERENCE)) {
        const label = match[1].toUpperCase();
        const path = [i, leafIndex];
        const start = match.index;
        const entries = markers.get(block) ?? [];
        entries.push({ label, path, start, end: start + match[0].length, isDefinition: false });
        markers.set(block, entries);
        if (!firstReferences.has(label)) firstReferences.set(label, { path, offset: start });
      }
    });
  }

  // Labels are stable in Markdown. The visible numbers follow the prose order.
  for (const label of firstReferences.keys()) {
    if (definitions.has(label)) numbers.set(label, numbers.size + 1);
  }
  return { definitions, firstReferences, markers, noteBlocks, numbers };
}

export function getFootnotes(value: Value) {
  const indexed = indexes.get(value) ?? indexFootnotes(value);
  indexes.set(value, indexed);
  return indexed;
}

export function getFootnoteInsertionPoint(editor: SlateEditor, point: Point) {
  const { markers, noteBlocks } = getFootnotes(editor.children);
  if (noteBlocks.has(point.path[0])) return null;
  const link = getLinkAbove(editor, { anchor: point, focus: point });
  if (link) point = editor.api.start(PathApi.next(link[1])) ?? point;
  const leaf = editor.api.node(point.path)?.[0];
  const block = editor.children[point.path[0]];
  if (!TextApi.isText(leaf) || !block || editor.api.isVoid(block) || block.type === "code_block") {
    return null;
  }
  if (!link && leaf.code) return { ...point, offset: leaf.text.length };
  const marker = markers.get(block)?.find((entry) =>
    PathApi.equals(point.path, entry.path) && point.offset > entry.start && point.offset < entry.end,
  );
  return marker ? { ...point, offset: marker.end } : point;
}

function parseNote(label: string, text: string) {
  const [first, ...rest] = text.split("\n");
  const markdown = [`[^${label}]: ${first}`, ...rest.map((line) => `    ${line}`)].join("\n");
  return parseMarkdownToPlate(markdown).nodes;
}

export function getFootnoteText(value: Value, definition: Definition) {
  return plateDocToMarkdown(value.slice(definition.marker.path[0], definition.end) as PlateValue)
    .replace(DEFINITION, "")
    .replace(/^ {4}/gm, "")
    .trim();
}

export function editFootnote(editor: SlateEditor, definition: Definition, text: string) {
  const start = definition.marker.path[0];
  const blocks = parseNote(definition.label, text).map((block, index) => {
    const previous = start + index < definition.end ? editor.children[start + index] : undefined;
    return previous ? { ...block, id: previous.id } : block;
  });
  editor.tf.withNewBatch(() => {
    editor.tf.withoutNormalizing(() => {
      for (let i = definition.end - 1; i >= start; i--) editor.tf.removeNodes({ at: [i] });
      editor.tf.insertNodes(blocks, { at: [start] });
    });
  });
}

export function insertFootnote(editor: SlateEditor, point: Point, text: string) {
  const { definitions, firstReferences, noteBlocks } = getFootnotes(editor.children);
  let number = 1;
  while (definitions.has(String(number)) || firstReferences.has(String(number))) number++;
  const label = String(number);

  // Extend a trailing Notes section and insert before later references' notes.
  let end = editor.children.length;
  while (end > point.path[0] + 1) {
    const block = editor.children[end - 1];
    if (block.type !== KEYS.p || block.listStyleType || getNodeText(block).trim()) break;
    end--;
  }
  let start = end;
  while (noteBlocks.has(start - 1)) start--;
  const previous = editor.children[start - 1];
  const hasHeading = previous && /^h[1-6]$/.test(previous.type) && NOTES_HEADING.test(getNodeText(previous).trim());
  const blocks = parseNote(label, text);
  if (start === end && !hasHeading) {
    blocks.unshift({ type: KEYS.h2, children: [{ text: FOOTNOTES_HEADING }] });
  }
  let insertionIndex = end;
  for (const [existingLabel, definition] of definitions) {
    const index = definition.marker.path[0];
    const reference = firstReferences.get(existingLabel);
    if (index >= start && index < end && reference && PointApi.compare(point, reference) <= 0) {
      insertionIndex = index;
      break;
    }
  }

  // Batch the anchor and definition so undo always removes both together.
  editor.tf.withNewBatch(() => {
    editor.tf.withoutNormalizing(() => {
      editor.tf.insertNodes({ text: `[^${label}]` }, { at: point, select: true });
      editor.tf.insertNodes(blocks, { at: [insertionIndex] });
    });
  });
}
