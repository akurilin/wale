import { readMemoryState } from "@/lib/assistant/memory";
import { listToolCapableModels } from "@/lib/assistant/model-catalog";
import { readApiToken } from "@/lib/auth/api-token";
import { requirePageAuth } from "@/lib/auth/server";
import { getAppUrl } from "@/lib/auth/session";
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
 * tiers and the personal API token agents use to download articles. Loads current settings and OpenRouter's tool-capable catalog on the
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

  await requirePageAuth(
    settingsPath({ from: fromDocId }),
  );

  const [initialSettings, initialModels, initialApiToken, initialMemory] =
    await Promise.all([
      readAppSettings(),
      listToolCapableModels().catch(() => []),
      readApiToken(),
      readMemoryState(),
    ]);

  const backHref = fromDocId
    ? docPath(fromDocId)
    : homePath();

  return (
    <SettingsPageClient
      initialSettings={initialSettings}
      initialModels={initialModels}
      initialApiToken={initialApiToken}
      initialMemory={initialMemory}
      appUrl={getAppUrl()}
      backHref={backHref}
    />
  );
}
