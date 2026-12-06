import { requirePageAuth } from "@/lib/auth/server";
import { homePath } from "@/lib/routes";
import { NoFileSelected } from "./no-file-selected";

type PageSearchParams = Promise<Record<string, string | string[] | undefined>>;

function getSingleParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Home entry point (`/`). Resolves the user's last opened document (or first
 * available document) on the client and redirects to `/d/[docId]`, or renders
 * the empty workspace state when no documents exist.
 */
export default async function Home({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  const params = await searchParams;
  const useTempStorage = getSingleParam(params.tmp) === "true";

  await requirePageAuth(homePath({ tmp: useTempStorage }));

  return <NoFileSelected useTempStorage={useTempStorage} />;
}
