import { NextResponse } from "next/server";
import { ImageUploadError } from "@/lib/assets/process";
import { verifyApiTokenRequest } from "@/lib/auth/api-token";
import { HugoImportError } from "@/lib/document/hugo-front-matter";
import { importHugo } from "@/lib/document/hugo-import";
import { isValidHugoDate } from "@/lib/document/hugo-meta-schema";

const OK = 200;
const CREATED = 201;
const BAD_REQUEST = 400;
const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const CONFLICT = 409;
const UNPROCESSABLE = 422;

// This route accepts bearer credentials only, including when a cookie is present.
export async function POST(req: Request) {
  const token = await verifyApiTokenRequest(req);
  if (!token)
    return NextResponse.json(
      { error: "Invalid token." },
      { status: UNAUTHORIZED },
    );
  if (!token.allowImport) {
    return NextResponse.json(
      { error: "Enable imports in Settings." },
      { status: FORBIDDEN },
    );
  }
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const sourcePath = form?.get("sourcePath");
  const modifiedAt = form?.get("modifiedAt") ?? null;
  const dryRun = form?.get("dryRun") ?? "false";
  if (
    !(file instanceof File) ||
    typeof sourcePath !== "string" ||
    (dryRun !== "true" && dryRun !== "false") ||
    (modifiedAt !== null &&
      (typeof modifiedAt !== "string" || !isValidHugoDate(modifiedAt)))
  ) {
    return NextResponse.json(
      {
        error:
          "Expected file, sourcePath, optional ISO modifiedAt and boolean dryRun.",
      },
      { status: BAD_REQUEST },
    );
  }

  try {
    const result = await importHugo(
      file,
      sourcePath,
      modifiedAt,
      dryRun === "true",
    );
    const status =
      result.status === "created"
        ? CREATED
        : result.status === "conflict"
          ? CONFLICT
          : OK;
    return NextResponse.json(result, { status });
  } catch (error) {
    if (error instanceof HugoImportError || error instanceof ImageUploadError) {
      return NextResponse.json(
        { status: "invalid", error: error.message },
        { status: UNPROCESSABLE },
      );
    }
    throw error;
  }
}
