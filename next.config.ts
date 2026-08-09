import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["better-sqlite3", "open-websearch"],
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
