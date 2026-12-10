import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  hugoMetaPatchSchema,
  normalizeHugoMeta,
  type HugoMeta,
} from "./hugo-meta-schema";

export class HugoImportError extends Error {}

// Preserve ordering, comments and custom fields. Editable values live only in
// the title and Hugo metadata, so subsequent edits always reach the export.
type Field = keyof HugoMeta | "title";
export type HugoLayout = {
  delimiter: "+++" | "---";
  lines: Array<string | { field: Field }>;
  finalNewline: boolean;
};

const fields = [
  "title",
  "date",
  "draft",
  "description",
  "subtitle",
  "tagline",
  "tags",
  "slug",
] as const;
const importSchema = hugoMetaPatchSchema.extend({
  title: z.string().trim().min(1),
  draft: z.boolean(),
  date: hugoMetaPatchSchema.shape.date.unwrap().unwrap().refine(Boolean),
  slug: hugoMetaPatchSchema.shape.slug.unwrap().unwrap().refine(Boolean),
});

export function parseHugoSource(source: string, pathSlug: string) {
  const delimiter = source.split("\n", 1)[0];
  if (delimiter !== "+++" && delimiter !== "---") {
    throw new HugoImportError(
      "Expected TOML (+++) or YAML (---) front matter.",
    );
  }
  const endMarker = "\n" + delimiter + "\n";
  const end = source.indexOf(endMarker);
  if (end < 0)
    throw new HugoImportError("Missing front matter closing delimiter.");
  const header = source.slice(delimiter.length + 1, end);
  const body = source.slice(end + endMarker.length);
  const toml = delimiter === "+++";
  let data: Record<string, unknown>;
  try {
    data = toml ? parseToml(header) : parseYaml(header);
  } catch (error) {
    throw new HugoImportError("Invalid front matter. " + String(error));
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new HugoImportError("Expected a front matter object.");
  }

  const values = Object.fromEntries(
    fields
      .filter((key) => Object.hasOwn(data, key))
      .map((key) => [key, data[key]]),
  );
  const result = importSchema.safeParse({ slug: pathSlug, ...values });
  if (!result.success) {
    throw new HugoImportError(
      result.error.issues
        .map((issue) => issue.path.join(".") + " — " + issue.message)
        .join("\n"),
    );
  }
  const { title, slug, date, ...rest } = result.data;
  const hugo = { ...normalizeHugoMeta(rest), date, slug };
  const seen = new Set<Field>();
  const lines = header.split("\n").map((line) => {
    const key = (toml ? /^(\w+)\s*=/ : /^(\w+):/).exec(line)?.[1];
    const field = fields.find((name) => name === key);
    if (!field) return line;
    seen.add(field);
    return { field };
  });
  for (const field of fields) {
    if (Object.hasOwn(data, field) && !seen.has(field)) {
      throw new HugoImportError("Use a top-level field for " + field);
    }
  }
  const layout: HugoLayout = {
    delimiter,
    lines,
    finalNewline: source.endsWith("\n"),
  };
  return { title, hugo, layout, body };
}

export function renderImportedHeader(
  layout: HugoLayout,
  title: string,
  hugo: HugoMeta,
) {
  const toml = layout.delimiter === "+++";
  const values = { ...hugo, title };
  const pending = new Set<Field>(fields);
  // A path-derived slug belongs in the filename only.
  pending.delete("slug");
  function render(field: Field): string[] {
    pending.delete(field);
    const value = values[field];
    if (value === undefined) return [];
    const encoded = Array.isArray(value)
      ? "[" + value.map((tag) => JSON.stringify(tag)).join(", ") + "]"
      : field === "date" && !toml
        ? value
        : JSON.stringify(value);
    return [field + (toml ? " = " : ": ") + encoded];
  }
  const lines = layout.lines.flatMap((line) =>
    typeof line === "string" ? [line] : render(line.field),
  );
  return [
    layout.delimiter,
    ...lines,
    ...Array.from(pending).flatMap(render),
    layout.delimiter,
  ].join("\n");
}
