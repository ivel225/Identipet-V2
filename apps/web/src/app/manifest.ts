import type { MetadataRoute } from "next";

// Next.js generates /manifest.webmanifest from this file.
// Docs: node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/01-metadata/manifest.md
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "IdentiPet — City Veterinary Office",
    short_name: "IdentiPet",
    description:
      "Staff system for identifying registered pets by collar tag, and for managing owners, vaccination records and household registration.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#ffffff",
    theme_color: "#0f766e",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "/icon-maskable.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
    ],
  };
}
