import type { NavIcon } from "./navigation";

/**
 * Inline single-path icons. Kept local rather than pulling an icon package —
 * eight glyphs do not justify a dependency, and inlining keeps them themeable
 * via currentColor.
 */
const PATHS: Record<NavIcon, string> = {
  dashboard: "M4 13h6V4H4v9Zm0 7h6v-5H4v5Zm10 0h6V11h-6v9Zm0-16v5h6V4h-6Z",
  scan: "M4 4h4v2H6v2H4V4Zm12 0h4v4h-2V6h-2V4ZM4 16h2v2h2v2H4v-4Zm14 0h2v4h-4v-2h2v-2ZM7 11h10v2H7v-2Z",
  pets: "M8.5 5a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM5 11.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm14 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM12 12c2.2 0 4.5 1.9 4.5 4.2 0 1.6-1.2 2.8-2.8 2.8-.7 0-1.2-.3-1.7-.3s-1 .3-1.7.3c-1.6 0-2.8-1.2-2.8-2.8C7.5 13.9 9.8 12 12 12Z",
  owners: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-4 0-8 2-8 5v1h16v-1c0-3-4-5-8-5Z",
  map: "m9 4-6 2v14l6-2 6 2 6-2V4l-6 2-6-2Zm0 2.2 6 2v11.6l-6-2V6.2Z",
  vaccinations: "M13 3l8 8-2 2-1-1-3 3 1 1-2 2-8-8 2-2 1 1 3-3-1-1 2-2Zm-9 15 4-4 2 2-4 4H4v-2Z",
  tags: "M10 3H3v7l11 11 7-7L10 3Zm-3 5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z",
  archive: "M3 4h18v4H3V4Zm1 5h16v11H4V9Zm5 3v2h6v-2H9Z",
  reports: "M5 3h9l5 5v13H5V3Zm8 1.5V9h4.5L13 4.5ZM8 12h8v2H8v-2Zm0 4h8v2H8v-2Z",
  users:
    "M9 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm7 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2 19c0-2.7 3.1-4.5 7-4.5s7 1.8 7 4.5v1H2v-1Zm15.5-4c2.5.3 4.5 1.8 4.5 4v1h-4.3v-1c0-1.5-.6-2.9-1.6-3.9.5-.1.9-.1 1.4-.1Z",
  audit: "M5 3h9l5 5v13H5V3Zm8 1.5V9h4.5L13 4.5ZM7 12h4v6H7v-6Zm5-2h2v8h-2v-8Zm5 4h-2v4h2v-4Z",
};

export function Icon({ name, className = "" }: { name: NavIcon; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className={className}
      fill="currentColor"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
