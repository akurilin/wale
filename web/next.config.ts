import type { NextConfig } from "next";

const APP_VERSION =
  process.env.RENDER_GIT_COMMIT?.trim() ||
  process.env.WALE_APP_VERSION?.trim() ||
  new Date().toISOString();

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  env: {
    NEXT_PUBLIC_APP_VERSION: APP_VERSION,
  },
};

export default nextConfig;
