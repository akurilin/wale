export const ASSET_ID_RE = /^ast_[A-Za-z0-9_-]{8,36}$/;

/**
 * Single-image upload cap. Kept safely under Next.js 16 Proxy's default 10 MB
 * request body buffer (leaving headroom for multipart framing overhead).
 */
export const MAX_IMAGE_UPLOAD_BYTES = 8 * 1024 * 1024;

/** Guard against decompression bombs (40 megapixels). */
export const MAX_IMAGE_PIXELS = 40_000_000;

/**
 * Soft workspace storage budget for Postgres `bytea` storage (500 MB) to avoid
 * silently filling a 1 GB Render Postgres disk (which can grow but never shrink).
 */
export const MAX_WORKSPACE_ASSET_BYTES = 500 * 1024 * 1024;

export type SupportedImageMime = "image/png" | "image/jpeg" | "image/webp";

export type AssetMetadata = {
  id: string;
  filename: string;
  mimeType: SupportedImageMime;
  byteSize: number;
  width: number;
  height: number;
  sha256: string;
  createdAt: string;
};

/**
 * Backend-agnostic binary blob interface. Implemented with Postgres `bytea`
 * today; swapping to Cloudflare R2 or S3 only replaces this adapter.
 */
export interface AssetStorage {
  put(sha256: string, data: Uint8Array): Promise<void>;
  get(sha256: string): Promise<Uint8Array | null>;
  delete(sha256: string): Promise<void>;
  getTotalBytes(): Promise<number>;
}

export function isValidAssetId(value: unknown): value is string {
  return typeof value === "string" && ASSET_ID_RE.test(value);
}

/** Builds the authenticated owner URL for an image asset. */
export function getOwnerAssetUrl(assetId: string): string {
  return `/api/assets/${encodeURIComponent(assetId)}`;
}

/** Builds the reviewer-scoped share URL for an image asset. */
export function getShareAssetUrl(token: string, assetId: string): string {
  return `/api/share/${encodeURIComponent(token)}/assets/${encodeURIComponent(assetId)}`;
}
