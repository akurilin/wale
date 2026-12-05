import type { NextConfig } from "next";

// Bake one build-time version string into both the client bundle and
// `/api/health` so open tabs detect a new deploy. In `next dev`, keep a stable
// `"dev"` value so local restarts and HMR don't trigger spurious refresh locks.
const appVersion =
  process.env.NEXT_PUBLIC_APP_VERSION ||
  process.env.RENDER_GIT_COMMIT ||
  (process.env.NODE_ENV === "production" ? String(Date.now()) : "dev");

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  env: {
    NEXT_PUBLIC_APP_VERSION: appVersion,
  },
};

export default nextConfig;
