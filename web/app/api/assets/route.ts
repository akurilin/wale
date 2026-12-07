import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/server";
import { ImageUploadError } from "@/lib/assets/process";
import { createImageAsset } from "@/lib/assets/storage";
import { MAX_IMAGE_UPLOAD_BYTES } from "@/lib/assets/types";

export const runtime = "nodejs";

/**
 * Accepts a single `multipart/form-data` image upload (`file`), validates its
 * magic bytes and pixel count, auto-orients and strips EXIF metadata via Sharp,
 * and persists the immutable asset in Postgres.
 */
export const POST = withAuth(async (req: Request) => {
  try {
    const contentLength = Number(req.headers.get("content-length") ?? "0");
    // Allow modest headroom above MAX_IMAGE_UPLOAD_BYTES for multipart boundaries.
    if (contentLength > MAX_IMAGE_UPLOAD_BYTES + 256 * 1024) {
      return NextResponse.json(
        {
          error: `Image exceeds the ${Math.floor(MAX_IMAGE_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`,
        },
        { status: 413 },
      );
    }

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json(
        { error: "Expected multipart/form-data with an image file." },
        { status: 400 },
      );
    }

    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Missing `file` field in upload." },
        { status: 400 },
      );
    }

    if (file.size === 0) {
      return NextResponse.json(
        { error: "Image file is empty." },
        { status: 400 },
      );
    }
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      return NextResponse.json(
        {
          error: `Image exceeds the ${Math.floor(MAX_IMAGE_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`,
        },
        { status: 413 },
      );
    }

    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const asset = await createImageAsset({
      rawBytes,
      originalFilename: file.name,
    });

    return NextResponse.json({ asset }, { status: 201 });
  } catch (err) {
    if (err instanceof ImageUploadError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[api/assets] Upload failed:", err);
    return NextResponse.json(
      { error: "Failed to upload image." },
      { status: 500 },
    );
  }
});
