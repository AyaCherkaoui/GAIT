import { ink } from "./lib/env";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The security check sets this so it can run next to a dev server in the same folder.
  ...(ink("DIST_DIR") ? { distDir: ink("DIST_DIR") } : {}),
  devIndicators: false,
  serverExternalPackages: ["googleapis", "mammoth", "unpdf"],
};

export default nextConfig;
