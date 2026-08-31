import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // @identipet/domain is published as TypeScript source rather than compiled
  // output, so both bundlers transpile it themselves. That keeps one source of
  // truth for the permission matrix and tag format across web and mobile, with
  // no build step to forget.
  transpilePackages: ["@identipet/domain"],

  // NOTE FOR STATIC HOSTING (tracked for the Chunk 23 handoff):
  // `headers()` is evaluated by the Next.js server and is NOT emitted by a
  // static export. If this app is ever moved to static hosting, every header
  // below must be reproduced in the CDN/proxy configuration instead. The same
  // applies to Route Handlers, Server Actions and middleware added later.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          // Stop MIME sniffing turning an uploaded pet photo into script.
          { key: "X-Content-Type-Options", value: "nosniff" },
          // This is a staff tool holding owner PII — never allow framing.
          { key: "X-Frame-Options", value: "DENY" },
          // Do not leak record identifiers in the Referer header to third
          // parties (notably the map tile host and Google Maps directions).
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Deny powerful features by default. Geolocation is re-enabled for
          // same-origin only, because household location capture needs it.
          {
            key: "Permissions-Policy",
            value: "camera=(self), geolocation=(self), microphone=(), payment=(), usb=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
