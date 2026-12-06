import { getSql } from "@/lib/db/client";
import {
  type AppSettings,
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
    where is_temporary = false
    limit 1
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
  },
): Promise<AppSettings> {
  const current = await readAppSettings();
  const next = normalizeAppSettings({
    ...current,
    assistantModels: {
      ...current.assistantModels,
      ...(patch.assistantModels ?? {}),
    },
  });

  const sql = getSql();
  await sql`
    insert into app_settings (is_temporary, settings, updated_at)
    values (false, ${sql.json(next)}, now())
    on conflict (is_temporary) do update
    set settings = excluded.settings,
        updated_at = now()
  `;

  return next;
}
