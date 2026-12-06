import { requirePageAuth } from "@/lib/auth/server";
import { homePath } from "@/lib/routes";
import { NoFileSelected } from "./no-file-selected";

/**
 * Home entry point (`/`). Resolves the user's last opened document (or first
 * available document) on the client and redirects to `/d/[docId]`, or renders
 * the empty workspace state when no documents exist.
 */
export default async function Home() {
  await requirePageAuth(homePath());

  return <NoFileSelected />;
}
