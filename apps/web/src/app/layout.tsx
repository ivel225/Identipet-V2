import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { ServiceWorkerRegistrar } from "@/components/pwa/service-worker";
import { InlineScript } from "@/components/shell/inline-script";

/*
  An explicit fallback stack on both faces.

  `next/font/google` fetches these at BUILD time and self-hosts the result, so
  a build on a machine without network access, or behind a proxy that blocks
  fonts.gstatic.com, produces an application whose text falls back. Without a
  stack named here that fallback is the browser default — which on Windows is a
  serif, and turns every screen in the app into something that looks broken
  rather than something that looks plain.

  The listed faces are the closest widely-installed neutrals per platform, and
  next/font computes a size-adjust for them so the swap does not reflow.
*/
const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
  fallback: ["Segoe UI Variable Text", "Segoe UI", "system-ui", "Roboto", "sans-serif"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
  fallback: ["Cascadia Mono", "Consolas", "ui-monospace", "Menlo", "monospace"],
});

export const metadata: Metadata = {
  title: {
    default: "IdentiPet",
    template: "%s · IdentiPet",
  },
  description:
    "Staff system for identifying registered pets by collar tag, and for managing owners, vaccination records and household registration.",
  applicationName: "IdentiPet",
  appleWebApp: { capable: true, title: "IdentiPet", statusBarStyle: "default" },
  // This is an internal staff tool holding owner PII. It must never be indexed.
  robots: { index: false, follow: false, nocache: true },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#0f766e" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1220" },
  ],
  width: "device-width",
  initialScale: 1,
  // Never block pinch-zoom — capping it fails WCAG 1.4.4.
  maximumScale: 5,
};

/*
  Stamp the stored theme BEFORE the browser paints.

  Applied in an effect instead, the page paints once in the system theme and
  then flips — a white flash on every navigation for anybody who chose dark,
  and this app is `force-dynamic` on every route, so every navigation is a
  fresh document.

  `system` deliberately stamps NOTHING. With no attribute the media query in
  globals.css decides, so the page keeps following the operating system when it
  changes mid-session without a listener anywhere.

  It must run inline in <head>, which the Content Security Policy would
  otherwise refuse: `script-src` is nonce-based with no `unsafe-inline`. The
  nonce is minted per request by src/proxy.ts and forwarded on `x-nonce`, which
  is the same value Next stamps onto its own scripts — so this reads it back
  rather than inventing one, because a second nonce would not be in the policy.
*/
const THEME_STAMP =
  '(function(){try{var v=localStorage.getItem("identipet-theme");' +
  'if(v==="light"||v==="dark"){document.documentElement.dataset.theme=v}}catch(e){}})()';

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    /*
      `suppressHydrationWarning` on <html>, and it is required rather than
      tidy. The server renders no `data-theme`; the script below adds one
      before React hydrates, and React would otherwise call that a mismatch it
      "won't patch up" — recovering by client-rendering from the nearest
      boundary, which throws away the correction and flashes.
    */
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <InlineScript html={THEME_STAMP} nonce={nonce} />
      </head>
      <body className="flex min-h-full flex-col font-sans">
        <a href="#main" className="skip-link">
          Skip to main content
        </a>
        <ServiceWorkerRegistrar />
        {children}
      </body>
    </html>
  );
}
