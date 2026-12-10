import { createHash } from "node:crypto";
import sharp, { type Sharp } from "sharp";
import {
  MAX_IMAGE_PIXELS,
  MAX_IMAGE_UPLOAD_BYTES,
  type SupportedImageMime,
} from "./types";

export class ImageUploadError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ImageUploadError";
    this.status = status;
  }
}

export type ProcessedImage = {
  data: Buffer;
  mimeType: SupportedImageMime;
  extension: "png" | "jpg" | "webp";
  width: number;
  height: number;
  byteSize: number;
  sha256: string;
};

type DetectedFormat = "png" | "jpeg" | "webp";

function detectImageFormatFromBytes(bytes: Uint8Array): DetectedFormat {
  if (bytes.length < 12) {
    throw new ImageUploadError("Image file is empty or corrupted.", 400);
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }

  // Explicitly detect SVG so users get a clear security explanation.
  const headText = Buffer.from(bytes.subarray(0, 256))
    .toString("utf8")
    .trimStart()
    .toLowerCase();
  if (headText.startsWith("<svg") || headText.includes("<svg")) {
    throw new ImageUploadError(
      "SVG images are not supported for security reasons. Please upload PNG, JPEG, or WebP.",
      415,
    );
  }

  // Explicitly detect HEIC/HEIF (ISO BMFF `ftyp` box) so iPhone users get a clear message.
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = Buffer.from(bytes.subarray(8, 12))
      .toString("ascii")
      .toLowerCase();
    if (
      brand.startsWith("hei") ||
      brand.startsWith("hev") ||
      brand === "mif1" ||
      brand === "msf1"
    ) {
      throw new ImageUploadError(
        "HEIC images are not supported across browsers. Please convert to JPEG, PNG, or WebP.",
        415,
      );
    }
  }

  throw new ImageUploadError(
    "Unsupported image format. Only PNG, JPEG, and WebP images are supported.",
    415,
  );
}

/**
 * Sanitizes a user-supplied filename into a clean, portable ASCII slug paired
 * with the server-verified image extension (never trusting the input extension).
 */
export function sanitizeAssetFilename(
  rawName: string | undefined | null,
  extension: "png" | "jpg" | "webp",
): string {
  const base = (rawName ?? "").split(/[\\/]/).pop() ?? "";
  const withoutExt = base.replace(/\.[a-zA-Z0-9]{1,8}$/, "");
  const slug = withoutExt
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "image"}.${extension}`;
}

/**
 * Validates raw uploaded image bytes, verifies the actual raster format,
 * and strips metadata on editor uploads. Hugo bundles retain original bytes.
 */
export async function processUploadedImage(
  rawBytes: Uint8Array,
  mode: "editor" | "hugo" = "editor",
): Promise<ProcessedImage> {
  if (rawBytes.byteLength === 0) {
    throw new ImageUploadError("Image file is empty.", 400);
  }
  if (rawBytes.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
    throw new ImageUploadError(
      `Image exceeds the ${Math.floor(MAX_IMAGE_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`,
      413,
    );
  }

  const detected = detectImageFormatFromBytes(rawBytes);

  try {
    const original = Buffer.from(rawBytes);
    const basePipeline = sharp(original, {
      limitInputPixels: MAX_IMAGE_PIXELS,
      failOn: "error",
    });

    const meta = await basePipeline.metadata();
    if (meta.format !== detected) {
      throw new ImageUploadError(
        "Image content does not match a valid PNG, JPEG, or WebP file.",
        415,
      );
    }

    // Metadata alone only checks the header. Decode the pixels for validation
    // while keeping the exact published file, including EXIF orientation.
    if (mode === "hugo") {
      await basePipeline.stats();
      return {
        data: original,
        mimeType: `image/${detected}`,
        extension: detected === "jpeg" ? "jpg" : detected,
        width: meta.autoOrient.width,
        height: meta.autoOrient.height,
        byteSize: original.byteLength,
        sha256: createHash("sha256").update(original).digest("hex"),
      };
    }

    // `.rotate()` applies EXIF orientation before stripping all EXIF/GPS metadata
    // (Sharp strips metadata by default unless `.withMetadata()` is called).
    const oriented = basePipeline.rotate();

    let encodedPipeline: Sharp;
    let mimeType: SupportedImageMime;
    let extension: "png" | "jpg" | "webp";

    if (detected === "jpeg") {
      encodedPipeline = oriented.jpeg({ quality: 90, mozjpeg: true });
      mimeType = "image/jpeg";
      extension = "jpg";
    } else if (detected === "webp") {
      encodedPipeline = oriented.webp({ quality: 90 });
      mimeType = "image/webp";
      extension = "webp";
    } else {
      encodedPipeline = oriented.png({ compressionLevel: 8 });
      mimeType = "image/png";
      extension = "png";
    }

    const { data, info } = await encodedPipeline.toBuffer({
      resolveWithObject: true,
    });

    if (!info.width || !info.height || data.byteLength === 0) {
      throw new ImageUploadError("Could not decode image dimensions.", 400);
    }

    if (data.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
      throw new ImageUploadError(
        `Processed image exceeds the ${Math.floor(MAX_IMAGE_UPLOAD_BYTES / (1024 * 1024))} MB storage limit.`,
        413,
      );
    }

    const sha256 = createHash("sha256").update(data).digest("hex");

    return {
      data,
      mimeType,
      extension,
      width: info.width,
      height: info.height,
      byteSize: data.byteLength,
      sha256,
    };
  } catch (err) {
    if (err instanceof ImageUploadError) throw err;
    const message =
      err instanceof Error && err.message.toLowerCase().includes("pixel limit")
        ? "Image dimensions are too large."
        : "Could not decode image. Ensure it is a valid PNG, JPEG, or WebP file.";
    throw new ImageUploadError(message, 400);
  }
}
