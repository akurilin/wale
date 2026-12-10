import type { TransactionSql } from "postgres";
import { randomBytes } from "node:crypto";
import { getSql } from "@/lib/db/client";
import {
  ImageUploadError,
  processUploadedImage,
  sanitizeAssetFilename,
} from "./process";
import {
  type AssetMetadata,
  type AssetStorage,
  isValidAssetId,
  MAX_WORKSPACE_ASSET_BYTES,
  type SupportedImageMime,
} from "./types";

type AssetRow = {
  id: string;
  filename: string;
  mime_type: string;
  byte_size: number;
  width: number;
  height: number;
  sha256: string;
  created_at: Date | string;
};

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function toAssetMetadata(row: AssetRow): AssetMetadata {
  return {
    id: row.id,
    filename: row.filename,
    mimeType: row.mime_type as SupportedImageMime,
    byteSize: Number(row.byte_size),
    width: Number(row.width),
    height: Number(row.height),
    sha256: row.sha256,
    createdAt: toIsoString(row.created_at),
  };
}

function generateAssetId(): string {
  return `ast_${randomBytes(9).toString("base64url")}`;
}

/**
 * Postgres `bytea` implementation of `AssetStorage`.
 * Content-addressed by `sha256` so duplicate uploads share one blob row.
 */
class PostgresAssetStorage implements AssetStorage {
  constructor(private readonly transaction?: TransactionSql) {}

  private get sql() {
    return this.transaction ?? getSql();
  }

  async put(sha256: string, data: Uint8Array): Promise<void> {
    const sql = this.sql;
    const buf = Buffer.from(data);
    await sql`
      insert into asset_blobs (sha256, data, byte_size)
      values (${sha256}, ${buf}, ${buf.byteLength})
      on conflict (sha256) do nothing
    `;
  }

  async get(sha256: string): Promise<Uint8Array | null> {
    const sql = this.sql;
    const [row] = await sql<{ data: Buffer | Uint8Array }[]>`
      select data from asset_blobs where sha256 = ${sha256} limit 1
    `;
    if (!row?.data) return null;
    return row.data instanceof Uint8Array ? row.data : Buffer.from(row.data);
  }

  async delete(sha256: string): Promise<void> {
    const sql = this.sql;
    await sql`delete from asset_blobs where sha256 = ${sha256}`;
  }

  async getTotalBytes(): Promise<number> {
    const sql = this.sql;
    const [row] = await sql<{ total: string | number | null }[]>`
      select coalesce(sum(byte_size), 0) as total from asset_blobs
    `;
    return Number(row?.total ?? 0);
  }
}

export const assetStorage: AssetStorage = new PostgresAssetStorage();

/**
 * Validates, auto-orients, EXIF-strips, deduplicates, and persists an uploaded
 * image asset, returning its immutable metadata row.
 */
export async function createImageAsset({
  rawBytes,
  originalFilename,
}: {
  rawBytes: Uint8Array;
  originalFilename?: string | null;
}): Promise<AssetMetadata> {
  const image = await prepareImageAsset(rawBytes, originalFilename);
  return getSql().begin(tx => saveImageAsset(tx, image));
}

// Bundles validate and serialize with the final asset IDs before writing any rows.
export async function prepareImageAsset(
  rawBytes: Uint8Array,
  originalFilename?: string | null,
  mode: "editor" | "hugo" = "editor",
) {
  const processed = await processUploadedImage(rawBytes, mode);
  const filename = sanitizeAssetFilename(originalFilename, processed.extension);

  return { id: generateAssetId(), filename, processed };
}

export async function saveImageAsset(
  sql: TransactionSql,
  { id, filename, processed }: Awaited<ReturnType<typeof prepareImageAsset>>,
): Promise<AssetMetadata> {
  const storage = new PostgresAssetStorage(sql);
  const [existingBlob] = await sql<{ sha256: string }[]>`
    select sha256 from asset_blobs where sha256 = ${processed.sha256} limit 1
  `;

  if (!existingBlob) {
    const totalBytes = await storage.getTotalBytes();
    if (totalBytes + processed.byteSize > MAX_WORKSPACE_ASSET_BYTES) {
      throw new ImageUploadError(
        "Workspace image storage limit reached. Please contact your administrator or upgrade storage.",
        507,
      );
    }
    await storage.put(processed.sha256, processed.data);
  }

  const [row] = await sql<AssetRow[]>`
    insert into assets (id, filename, mime_type, byte_size, width, height, sha256)
    values (
      ${id},
      ${filename},
      ${processed.mimeType},
      ${processed.byteSize},
      ${processed.width},
      ${processed.height},
      ${processed.sha256}
    )
    returning id, filename, mime_type, byte_size, width, height, sha256, created_at
  `;

  return toAssetMetadata(row);
}

/** Fetches immutable metadata for a single asset ID. */
export async function getAssetMetadata(
  id: string,
): Promise<AssetMetadata | null> {
  if (!isValidAssetId(id)) return null;
  const sql = getSql();
  const [row] = await sql<AssetRow[]>`
    select id, filename, mime_type, byte_size, width, height, sha256, created_at
    from assets
    where id = ${id}
    limit 1
  `;
  return row ? toAssetMetadata(row) : null;
}

/** Fetches immutable metadata for a batch of asset IDs. */
export async function getAssetsMetadataByIds(
  ids: Iterable<string>,
): Promise<Map<string, AssetMetadata>> {
  const uniqueIds = Array.from(new Set(ids)).filter(isValidAssetId);
  const map = new Map<string, AssetMetadata>();
  if (uniqueIds.length === 0) return map;

  const sql = getSql();
  const rows = await sql<AssetRow[]>`
    select id, filename, mime_type, byte_size, width, height, sha256, created_at
    from assets
    where id in ${sql(uniqueIds)}
  `;
  for (const row of rows) {
    map.set(row.id, toAssetMetadata(row));
  }
  return map;
}

/** Fetches both metadata and raw image bytes for a single asset ID. */
export async function getAssetBinary(
  id: string,
): Promise<{ meta: AssetMetadata; data: Uint8Array } | null> {
  const meta = await getAssetMetadata(id);
  if (!meta) return null;
  const data = await assetStorage.get(meta.sha256);
  if (!data) return null;
  return { meta, data };
}

/**
 * Walks any Plate document (or nested block array) and returns all valid
 * `assetId`s referenced by `img` blocks in document order.
 */
export function extractAssetIdsFromDoc(doc: unknown): Set<string> {
  const ids = new Set<string>();
  const walk = (node: unknown, depth: number) => {
    if (depth > 20 || !node) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth);
      return;
    }
    if (typeof node !== "object") return;
    const candidate = node as {
      type?: unknown;
      assetId?: unknown;
      children?: unknown;
    };
    if (candidate.type === "img" && isValidAssetId(candidate.assetId)) {
      ids.add(candidate.assetId);
    }
    if (Array.isArray(candidate.children)) {
      walk(candidate.children, depth + 1);
    }
  };
  walk(doc, 0);
  return ids;
}
