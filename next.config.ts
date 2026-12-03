import { ink } from "./lib/env";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The security check sets this so it can run next to a dev server in the same folder.
  ...(ink("DIST_DIR") ? { distDir: ink("DIST_DIR") } : {}),
  // The Docker build sets this: a self-contained server in .next/standalone (see Dockerfile).
  ...(ink("STANDALONE") ? { output: "standalone" as const } : {}),
  devIndicators: false,
  serverExternalPackages: ["googleapis", "mammoth", "unpdf"],
};

export default nextConfig;
