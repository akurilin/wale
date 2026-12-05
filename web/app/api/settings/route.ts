import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/server";
import { readAppSettings, updateAppSettings } from "@/lib/settings/storage";

const updateSettingsSchema = z.object({
  assistantModels: z
    .object({
      fastModelId: z.string().trim().min(1).optional(),
      deepModelId: z.string().trim().min(1).optional(),
    })
    .optional(),
});

/** Returns the workspace's persisted assistant model settings. */
export const GET = withAuth(async (req: NextRequest) => {
  const temporary = req.nextUrl.searchParams.get("tmp") === "true";
  try {
    const settings = await readAppSettings({ temporary });
    return NextResponse.json({ settings });
  } catch {
    return NextResponse.json(
      { error: "Failed to read settings." },
      { status: 500 },
    );
  }
});

/** Updates workspace-level assistant model settings. */
export const PUT = withAuth(async (req: NextRequest) => {
  const temporary = req.nextUrl.searchParams.get("tmp") === "true";

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = updateSettingsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid settings payload." },
      { status: 400 },
    );
  }

  try {
    const settings = await updateAppSettings(parsed.data, { temporary });
    return NextResponse.json({ settings });
  } catch {
    return NextResponse.json(
      { error: "Failed to save settings." },
      { status: 500 },
    );
  }
});
