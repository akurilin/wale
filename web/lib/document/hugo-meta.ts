import { getSql } from "@/lib/db/client";
import { DocumentNotFoundError } from "./errors";
import {
  applyHugoMetaPatch,
  formatHugoDate,
  slugifyForHugo,
  type HugoMeta,
  type HugoMetaPatch,
} from "./hugo-meta-schema";

export type FrozenHugoMeta = HugoMeta & { slug: string; date: string };

// Build the same complete object for the editor, API and backup JSON.
export function hugoProjection() {
  const sql = getSql();
  return sql`jsonb_build_object(
    'slug', hugo_slug, 'date', hugo_date, 'draft', hugo_draft,
    'description', hugo_description, 'subtitle', hugo_subtitle,
    'tagline', hugo_tagline, 'tags', hugo_tags,
    'categories', hugo_categories, 'popular', hugo_popular
  )`;
}

export function hugoColumns(hugo: HugoMeta) {
  return {
    hugo_slug: hugo.slug,
    hugo_date: hugo.date,
    hugo_draft: hugo.draft,
    hugo_description: hugo.description,
    hugo_subtitle: hugo.subtitle,
    hugo_tagline: hugo.tagline,
    hugo_tags: hugo.tags,
    hugo_categories: hugo.categories,
    hugo_popular: hugo.popular,
  };
}

export async function readHugoMeta(docId: string): Promise<HugoMeta> {
  const sql = getSql();
  const [row] = await sql<{ hugo: HugoMeta }[]>`
    select ${hugoProjection()} as hugo from documents
    where id = ${docId} and deleted_at is null
  `;
  if (!row) throw new DocumentNotFoundError(docId);
  return row.hugo;
}

// Read under the row lock so panel edits, assistant patches and first exports
// all merge with the latest version of the article.
async function editHugoMeta<T extends HugoMeta>(
  docId: string,
  edit: (current: HugoMeta) => T,
): Promise<T> {
  return getSql().begin(async (tx) => {
    const [row] = await tx<{ hugo: HugoMeta }[]>`
      select ${hugoProjection()} as hugo from documents
      where id = ${docId} and deleted_at is null for update
    `;
    if (!row) throw new DocumentNotFoundError(docId);
    const saved = edit(row.hugo);
    await tx`
      update documents set ${tx(hugoColumns(saved))}, updated_at = now()
      where id = ${docId}
    `;
    return saved;
  });
}

export function updateHugoMeta(docId: string, patch: HugoMetaPatch) {
  return editHugoMeta(docId, (current) => applyHugoMetaPatch(current, patch));
}

/** Pin the slug and date once so repeated exports keep the same URL and date. */
export async function freezeHugoIdentity(
  docId: string,
  { title, timeZone }: { title: string; timeZone: string | undefined },
): Promise<FrozenHugoMeta> {
  const current = await readHugoMeta(docId);
  if (current.slug && current.date) {
    return { ...current, slug: current.slug, date: current.date };
  }
  return editHugoMeta(docId, (hugo) => ({
    ...hugo,
    slug: hugo.slug ?? slugifyForHugo(title, docId),
    date: hugo.date ?? formatHugoDate(new Date(), timeZone),
  }));
}
