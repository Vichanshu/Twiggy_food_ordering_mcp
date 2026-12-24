import type { NextConfig } from "next";

// The Python service that runs the MCP server. Read at build time.
const aiServiceUrl = process.env.AI_SERVICE_URL ?? "http://localhost:8000";

const nextConfig: NextConfig = {
  // Stops `next dev` writing extra rule files into the app; the root AGENTS.md covers this.
  agentRules: false,
  experimental: { agentUpgrade: false },
  async rewrites() {
    return [
      { source: "/mcp", destination: `${aiServiceUrl}/mcp` },
      {
        source: "/.well-known/oauth-protected-resource/mcp",
        destination: `${aiServiceUrl}/.well-known/oauth-protected-resource/mcp`,
      },
    ];
  },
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
