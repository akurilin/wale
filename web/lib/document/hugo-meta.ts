import {
  applyHugoMetaPatch,
  formatHugoDate,
  normalizeHugoMeta,
  slugifyForHugo,
  type HugoMeta,
  type HugoMetaPatch,
} from "./hugo-meta-schema";
import { readDocumentMeta, updateDocumentMeta } from "./storage";

export type FrozenHugoMeta = HugoMeta & { slug: string; date: string };

/** Server-side reads and row-locked edits of an article's Hugo front matter. */

export async function readHugoMeta(docId: string): Promise<HugoMeta> {
  return normalizeHugoMeta((await readDocumentMeta(docId)).hugo);
}

/**
 * Merges a validated patch under the document's row lock, so the writer
 * editing one field never drops a field the assistant just filled in.
 */
export async function updateHugoMeta(
  docId: string,
  patch: HugoMetaPatch,
): Promise<HugoMeta> {
  let saved: HugoMeta = {};
  await updateDocumentMeta(docId, (meta) => {
    saved = applyHugoMetaPatch(normalizeHugoMeta(meta.hugo), patch);
    meta.hugo = saved;
  });
  return saved;
}

/**
 * Pins the slug and date the first time an article is exported, so later
 * exports overwrite the same `content/blog/<slug>/` folder with the same
 * date even after the title changes. Returns the meta the export should use.
 *
 * Slugs are not checked for uniqueness across articles, on purpose: two
 * articles only collide if their titles slugify the same (e.g. "What's
 * Next?" and "Whats Next"), and article titles are deliberately never
 * repeated. We discussed it and accept that risk rather than add a check.
 */
export async function freezeHugoIdentity(
  docId: string,
  { title, timeZone }: { title: string; timeZone: string | undefined },
): Promise<FrozenHugoMeta> {
  const current = await readHugoMeta(docId);
  if (current.slug && current.date) {
    return { ...current, slug: current.slug, date: current.date };
  }
  let saved!: FrozenHugoMeta;
  await updateDocumentMeta(docId, (meta) => {
    const hugo = normalizeHugoMeta(meta.hugo);
    saved = {
      ...hugo,
      slug: hugo.slug ?? slugifyForHugo(title, docId),
      date: hugo.date ?? formatHugoDate(new Date(), timeZone),
    };
    meta.hugo = saved;
  });
  return saved;
}
