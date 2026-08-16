import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["better-sqlite3", "open-websearch"],
  // sharp 0.35+ loads libvips (libvips-cpp.so) via dlopen at runtime, so the
  // standalone file tracer never sees it and the production image crashes with
  // ERR_DLOPEN_FAILED. Force-include the libvips packages. Paths target the
  // pnpm .pnpm store since @img/* is not hoisted to the root node_modules.
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/.pnpm/@img+sharp-libvips-*/node_modules/@img/sharp-libvips-*/**",
      "./node_modules/.pnpm/@img+sharp-*/node_modules/@img/sharp-*/**",
    ],
  },
  allowedDevOrigins: ["mair-4.local"],
  // Suppress request logging for the high-frequency chat polling endpoint
  // (it polls every 1.5s while the agent is working). Other routes log normally.
  logging: {
    incomingRequests: {
      ignore: [/^\/api\/chat\/turns/],
    },
  },
};

export default nextConfig;
