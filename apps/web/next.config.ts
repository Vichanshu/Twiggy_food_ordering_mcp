import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Stops `next dev` writing extra rule files into the app; the root AGENTS.md covers this.
  agentRules: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
