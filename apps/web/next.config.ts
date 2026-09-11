import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // @identipet/domain is published as TypeScript source rather than compiled
  // output, so both bundlers transpile it themselves. That keeps one source of
  // truth for the permission matrix and tag format across web and mobile, with
  // no build step to forget.
  transpilePackages: ["@identipet/domain"],

  experimental: {
    // Holds a failed navigation, prefetch or Server Action pending during a
    // connectivity drop and retries it on reconnect, and exposes the
    // `useOffline` hook. Its connectivity check is more honest than
    // navigator.onLine, which reports true on Wi-Fi with no upstream — the
    // pilot network's most common failure.
    //
    // Consequence, not a side note: framework-level retry can re-send a
    // mutation with no application code involved, which is exactly why every
    // write carries a client_operation_id and the sync endpoint is idempotent.
    useOffline: true,
  },

  // NOTE FOR STATIC HOSTING (tracked for the Chunk 23 handoff):
  // `headers()` is evaluated by the Next.js server and is NOT emitted by a
  // static export. If this app is ever moved to static hosting, every header
  // below must be reproduced in the CDN/proxy configuration instead. The same
  // applies to Route Handlers, Server Actions and middleware added later.
  async headers() {
    return [
      {
        // The service worker must never itself be cached, or a caching-policy
        // fix cannot be rolled out to devices already running the old one.
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          // A service worker has more reach than any page: lock it to
          // same-origin script so a compromised third party cannot extend it.
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
          // Scope is the whole origin; state that explicitly.
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          // Stop MIME sniffing turning an uploaded pet photo into script.
          { key: "X-Content-Type-Options", value: "nosniff" },
          // This is a staff tool holding owner PII — never allow framing.
          { key: "X-Frame-Options", value: "DENY" },
          // Enforce HTTPS after the first secure visit. This is intentionally
          // sent by the app (rather than only documented for the reverse
          // proxy), so every production response including API routes carries
          // the transport policy. Browsers ignore it on local HTTP.
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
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
