import { getSql } from "@/lib/db/client";
import {
  type AppSettings,
  type AssistantSkill,
  DEFAULT_APP_SETTINGS,
  normalizeAppSettings,
} from "./types";

/**
 * Reads workspace settings from Postgres, filling any missing fields with
 * defaults so new settings roll out cleanly without requiring backfills.
 */
export async function readAppSettings(): Promise<AppSettings> {
  const sql = getSql();
  const rows = await sql<{ settings: unknown }[]>`
    select settings
    from app_settings
  `;

  if (rows.length === 0) {
    return DEFAULT_APP_SETTINGS;
  }

  return normalizeAppSettings(rows[0].settings);
}

/**
 * Merges partial updates into workspace settings and persists them in Postgres.
 */
export async function updateAppSettings(
  patch: {
    assistantModels?: {
      fastModelId?: string;
      deepModelId?: string;
    };
    skills?: AssistantSkill[];
  },
): Promise<AppSettings> {
  const current = await readAppSettings();
  const next = normalizeAppSettings({
    ...current,
    assistantModels: {
      ...current.assistantModels,
      ...(patch.assistantModels ?? {}),
    },
    skills: patch.skills !== undefined ? patch.skills : current.skills,
  });

  const sql = getSql();
  await sql`
    insert into app_settings (settings)
    values (${sql.json(next)})
    on conflict (singleton) do update
    set settings = excluded.settings,
        updated_at = now()
  `;

  return next;
}
