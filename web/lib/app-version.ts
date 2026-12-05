/**
 * Build-time version identifier inlined into both the client bundle and
 * `/api/health` via `next.config.ts`.
 */
export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "";
