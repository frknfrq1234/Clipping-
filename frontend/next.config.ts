import type { NextConfig } from "next";

// The API, MCP and OAuth endpoints are served under this app's own address, so cookies stay
// first-party and there is no CORS to configure. Read when the app is built.
const backend = (process.env.BACKEND_URL ?? (process.env.VERCEL ? "" : "http://localhost:8000")).replace(/\/+$/, "");
const paths = ["/api/:path*", "/mcp", "/authorize", "/token", "/register", "/revoke", "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/:path*"];

// NEXT_PUBLIC_EDITION=browser builds a static site instead, for GitHub Pages: see lib/edition.ts and docs/BROWSER.md.
// Pages named page.server.tsx or page.browser.tsx belong to one edition only.
const browser: NextConfig = {
  output: "export",
  basePath: process.env.NEXT_PUBLIC_BASE_PATH ?? "",
  trailingSlash: true,
  devIndicators: false,
  allowedDevOrigins: (process.env.DEV_ORIGINS ?? "").split(",").filter(Boolean),
  env: { BACKEND_CONFIGURED: "" },
  pageExtensions: ["browser.tsx", "tsx"],
};

const server: NextConfig = {
  pageExtensions: ["server.tsx", "tsx"],
  output: "standalone",
  poweredByHeader: false,
  devIndicators: false,
  env: { BACKEND_CONFIGURED: backend ? "1" : "" },
  allowedDevOrigins: (process.env.DEV_ORIGINS ?? "").split(",").filter(Boolean),
  // Writing captions with an AI model can take a while; the default of 30 s would cut it off.
  experimental: { proxyTimeout: 600_000 },
  async rewrites() {
    return backend ? paths.map((source) => ({ source, destination: backend + source })) : [];
  },
  async headers() {
    return [
      {
        source: "/((?!api/).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Content-Security-Policy", value: `frame-ancestors ${process.env.FRAME_ANCESTORS ?? "'self'"}; object-src 'none'; base-uri 'self'` },
        ],
      },
    ];
  },
};
export default process.env.NEXT_PUBLIC_EDITION === "browser" ? browser : server;
