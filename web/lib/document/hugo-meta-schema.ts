import { z } from "zod";

/**
 * Client-safe shape, limits and helpers for an article's Hugo front matter,
 * stored as `documents.meta.hugo`. Field hints mirror the comments in
 * `~/code/hugosite/archetypes/blog.md` so the UI, the assistant and the
 * export all describe the same thing.
 *
 * `slug` and `date` are frozen on first export: renaming the article later
 * must not move the post to a new folder (URL), and re-exporting must not
 * bump its publish date.
 */
export type HugoMeta = {
  slug?: string;
  /** Hugo date: `YYYY-MM-DD` or ISO 8601 with offset, e.g. `2026-12-08T21:30:00-05:00`. */
  date?: string;
  /** Unset means draft, like the archetype. */
  draft?: boolean;
  description?: string;
  subtitle?: string;
  tagline?: string;
  tags?: string[];
};

export const HUGO_TAGLINE_MAX = 40;
const HUGO_TEXT_MAX = 500;
const HUGO_TAG_MAX = 40;
// Keep generated names short, but accept longer existing blog paths.
const GENERATED_SLUG_MAX = 60;
const HUGO_SLUG_MAX = 255;

export const HUGO_FIELD_HINTS = {
  description: "Search results and link previews. One or two sentences.",
  subtitle: "Blog list and post page. One sentence saying what the post covers.",
  tagline: `Homepage grid. ${HUGO_TAGLINE_MAX} characters max, one line. Add detail; don't repeat the title.`,
  tags: "Lowercase topic tags.",
  slug: "Folder and URL path under /blog/. Lowercase letters, digits and dashes.",
  date: "Publish date, e.g. 2026-12-08 or 2026-12-08T09:00:00-05:00.",
} as const;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Straight, curly and modifier-letter apostrophes (', ‘, ’, ʼ).
const APOSTROPHES_RE = /['‘’ʼ]/g;
// Date only, or date-time with seconds optional and an explicit offset (Z or ±HH:MM).
const HUGO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

export function isValidHugoDate(value: string): boolean {
  return HUGO_DATE_RE.test(value) && !Number.isNaN(Date.parse(value));
}

/**
 * Partial update. A field set to `""` or `null` is cleared (unset),
 * so the export falls back to its default for it.
 */
export const hugoMetaPatchSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .max(HUGO_SLUG_MAX)
      .refine((v) => v === "" || SLUG_RE.test(v), "Use lowercase letters, digits and single dashes.")
      .nullable()
      .optional()
      .describe(HUGO_FIELD_HINTS.slug),
    date: z
      .string()
      .trim()
      .refine((v) => v === "" || isValidHugoDate(v), "Use YYYY-MM-DD or an ISO 8601 date-time with offset.")
      .nullable()
      .optional()
      .describe(HUGO_FIELD_HINTS.date),
    draft: z.boolean().optional().describe("true keeps the post unpublished."),
    description: z.string().trim().max(HUGO_TEXT_MAX).nullable().optional().describe(HUGO_FIELD_HINTS.description),
    subtitle: z.string().trim().max(HUGO_TEXT_MAX).nullable().optional().describe(HUGO_FIELD_HINTS.subtitle),
    tagline: z
      .string()
      .trim()
      .max(HUGO_TAGLINE_MAX)
      .refine((v) => !v.includes("\n"), "One line only.")
      .nullable()
      .optional()
      .describe(HUGO_FIELD_HINTS.tagline),
    tags: z
      .array(z.string().trim().min(1).max(HUGO_TAG_MAX))
      .nullable()
      .optional()
      .describe(`${HUGO_FIELD_HINTS.tags} Replaces the whole list.`),
  })
  .strict();

export type HugoMetaPatch = z.input<typeof hugoMetaPatchSchema>;

/** Applies a validated patch: empty values delete the field. Tags are deduplicated. */
export function applyHugoMetaPatch(current: HugoMeta, patch: HugoMetaPatch): HugoMeta {
  const next: HugoMeta = { ...current };
  const textKeys = ["slug", "date", "description", "subtitle", "tagline"] as const;
  for (const key of textKeys) {
    if (!(key in patch)) continue;
    const value = patch[key]?.trim();
    if (value) next[key] = value;
    else delete next[key];
  }
  if (patch.draft !== undefined) next.draft = patch.draft;
  if ("tags" in patch) {
    const tags = [...new Set((patch.tags ?? []).map((tag) => tag.trim()).filter(Boolean))];
    if (patch.tags) next.tags = tags;
    else delete next.tags;
  }
  return next;
}

/** Drops anything that isn't a well-formed field (older or hand-edited rows). */
export function normalizeHugoMeta(value: unknown): HugoMeta {
  if (!value || typeof value !== "object") return {};
  const parsed = hugoMetaPatchSchema.safeParse(
    Object.fromEntries(
      Object.entries(value).filter(([key]) => key in hugoMetaPatchSchema.shape),
    ),
  );
  return parsed.success ? applyHugoMetaPatch({}, parsed.data) : {};
}

/**
 * Produces a URL- and filesystem-safe ASCII slug for a Hugo Leaf Bundle
 * directory (`content/blog/<slug>/`). Falls back to `article-<id>` when the
 * title is empty or non-Latin so distinct posts never collide on `untitled`.
 */
export function slugifyForHugo(title: string, fallbackId: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    // Drop apostrophes instead of splitting on them, like existing posts:
    // "Telling Your Company's Story" -> telling-your-companys-story.
    .replace(APOSTROPHES_RE, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, GENERATED_SLUG_MAX)
    .replace(/-+$/, "");
  if (slug.length > 0) return slug;
  const safeFallback = fallbackId.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  return `article-${safeFallback || "post"}`;
}

/**
 * Formats `date` as a Hugo date in the writer's time zone, matching existing
 * posts, e.g. `2026-12-08T21:56:53-05:00`. Unknown zones fall back to UTC.
 */
export function formatHugoDate(date: Date, timeZone: string | undefined): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset",
    }).formatToParts(date);
  } catch {
    return formatHugoDate(date, "UTC");
  }
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  // longOffset reads "GMT-05:00", or bare "GMT" for a zero offset.
  const offset = get("timeZoneName").replace("GMT", "") || "+00:00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}${offset}`;
}
