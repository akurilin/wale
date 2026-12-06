import { listToolCapableModels } from "@/lib/assistant/model-catalog";
import { requirePageAuth } from "@/lib/auth/server";
import { isValidDocumentId } from "@/lib/document/storage";
import { docPath, homePath, settingsPath } from "@/lib/routes";
import { readAppSettings } from "@/lib/settings/storage";
import { SettingsPageClient } from "./settings-page-client";

type SettingsSearchParams = Promise<
  Record<string, string | string[] | undefined>
>;

function getSingleParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Workspace settings page for configuring Wale's Fast and Deep assistant model
 * tiers. Loads current settings and OpenRouter's tool-capable catalog on the
 * server so pickers render immediately without a loading flash.
 */
export default async function SettingsPage({
  searchParams,
}: {
  searchParams: SettingsSearchParams;
}) {
  const params = await searchParams;
  const fromDocParam = getSingleParam(params.from);
  const fromDocId =
    fromDocParam && isValidDocumentId(fromDocParam) ? fromDocParam : undefined;
  const useTempStorage = getSingleParam(params.tmp) === "true";

  await requirePageAuth(
    settingsPath({ from: fromDocId, tmp: useTempStorage }),
  );

  const [initialSettings, initialModels] = await Promise.all([
    readAppSettings({ temporary: useTempStorage }),
    listToolCapableModels().catch(() => []),
  ]);

  const backHref = fromDocId
    ? docPath(fromDocId, { tmp: useTempStorage })
    : homePath({ tmp: useTempStorage });

  return (
    <SettingsPageClient
      initialSettings={initialSettings}
      initialModels={initialModels}
      backHref={backHref}
      useTempStorage={useTempStorage}
    />
  );
}
