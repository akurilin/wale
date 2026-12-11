import { randomUUID } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/server";
import { readAppSettings, updateAppSettings } from "@/lib/settings/storage";
import {
  type AssistantSkill,
  isValidSkillCommand,
  MAX_ASSISTANT_SKILLS,
  MAX_SKILL_PROMPT_CHARS,
  normalizeSkillCommand,
} from "@/lib/settings/types";

const skillInputSchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  command: z.string(),
  prompt: z.string(),
});

const updateSettingsSchema = z.object({
  assistantModels: z
    .object({
      fastModelId: z.string().trim().min(1).optional(),
      deepModelId: z.string().trim().min(1).optional(),
    })
    .optional(),
  skills: z.array(skillInputSchema).optional(),
});

function validateAndNormalizeSkills(
  rawSkills: ReadonlyArray<z.infer<typeof skillInputSchema>>,
): { ok: true; skills: AssistantSkill[] } | { ok: false; error: string } {
  if (rawSkills.length > MAX_ASSISTANT_SKILLS) {
    return {
      ok: false,
      error: `At most ${MAX_ASSISTANT_SKILLS} skills are allowed.`,
    };
  }

  const normalized: AssistantSkill[] = [];
  const seenCommands = new Set<string>();

  for (const raw of rawSkills) {
    const command = normalizeSkillCommand(raw.command);
    if (!command) {
      return {
        ok: false,
        error: "Each skill must have a slash command.",
      };
    }
    if (!isValidSkillCommand(command)) {
      return {
        ok: false,
        error: `Invalid slash command "/${command}". Use 1–48 letters, numbers, hyphens, or underscores.`,
      };
    }
    if (seenCommands.has(command)) {
      return {
        ok: false,
        error: `Duplicate slash command "/${command}". Each skill must have a unique command.`,
      };
    }

    const prompt = raw.prompt.trim();
    if (!prompt) {
      return {
        ok: false,
        error: `Skill "/${command}" must have instructions.`,
      };
    }
    if (prompt.length > MAX_SKILL_PROMPT_CHARS) {
      return {
        ok: false,
        error: `Skill "/${command}" instructions exceed the ${MAX_SKILL_PROMPT_CHARS.toLocaleString("en-US")}-character limit.`,
      };
    }

    seenCommands.add(command);
    normalized.push({
      id: raw.id?.trim() || randomUUID(),
      command,
      prompt,
    });
  }

  return { ok: true, skills: normalized };
}

/** Returns the workspace's persisted assistant settings (models and skills). */
export const GET = withAuth(async () => {
  try {
    const settings = await readAppSettings();
    return NextResponse.json(
      { settings },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Failed to read settings." },
      { status: 500 },
    );
  }
});

/** Updates workspace-level assistant settings without clobbering omitted fields. */
export const PUT = withAuth(async (req: NextRequest) => {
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

  let validatedSkills: AssistantSkill[] | undefined;
  if (parsed.data.skills !== undefined) {
    const result = validateAndNormalizeSkills(parsed.data.skills);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    validatedSkills = result.skills;
  }

  try {
    const settings = await updateAppSettings({
      assistantModels: parsed.data.assistantModels,
      skills: validatedSkills,
    });
    return NextResponse.json({ settings });
  } catch {
    return NextResponse.json(
      { error: "Failed to save settings." },
      { status: 500 },
    );
  }
});
