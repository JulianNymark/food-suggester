import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["better-sqlite3", "open-websearch"],
  allowedDevOrigins: ["mair-4.local"],
};

export default nextConfig;
