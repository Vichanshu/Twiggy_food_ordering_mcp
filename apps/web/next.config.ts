import type { NextConfig } from "next";

// The Python service that runs the MCP server. Read at build time.
const aiServiceUrl = process.env.AI_SERVICE_URL ?? "http://localhost:8000";

const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  // No other site may put these pages in a frame and have the user click them.
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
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
