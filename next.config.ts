import type { NextConfig } from "next";
const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  // Neander's shared runtime patches the Scheduler client it loads from node_modules; a bundled
  // copy would bypass it and call AWS without credentials.
  serverExternalPackages: ["@aws-sdk/client-scheduler"],
};
export default config;
