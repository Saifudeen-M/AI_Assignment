import type { NextConfig } from "next";

// The browser only talks to the Next.js origin. /api/* is forwarded to the Express server,
// so session cookies are same-origin and the API never needs a public address.
const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  turbopack: {
    root: process.cwd(),
  },
  experimental: {
    // Next buffers proxied request bodies (default 10 MB). Uploads can be 20 MB,
    // so allow a little more than that to cover multipart overhead.
    proxyClientMaxBodySize: "25mb",
  },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${BACKEND_URL}/api/:path*` },
    ];
  },
};

export default nextConfig;
