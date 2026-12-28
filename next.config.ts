import type { NextConfig } from "next";
const config: NextConfig = {
  output: "standalone",
  // Development only: away from the account row at the foot of the sidebar.
  devIndicators: { position: "bottom-right" },
  outputFileTracingRoot: process.cwd(),
  // Neander's shared runtime patches the Scheduler client it loads from node_modules; a bundled
  // copy would bypass it and call AWS without credentials.
  serverExternalPackages: ["@aws-sdk/client-scheduler"],
};
export default config;
