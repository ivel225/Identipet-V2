import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { ServiceWorkerRegistrar } from "@/components/pwa/service-worker";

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

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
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
