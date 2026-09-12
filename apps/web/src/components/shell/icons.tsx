import type { SVGProps } from "react";
import type { NavIcon } from "./navigation";

/**
 * The shell's glyphs: navigation, the dashboard and the account menu.
 *
 * Outline icons on a 24-unit grid, drawn in `currentColor` with round caps and
 * joins, so every glyph takes the contrast of the text beside it and they read
 * as one family. Hand-drawn rather than a dependency: a few dozen path strings
 * do not justify shipping a library.
 *
 * Decorative by default — `aria-hidden` — because every one of these sits
 * beside a label that already carries the meaning.
 */

/** A circle as path data, so every glyph is simply a list of paths. */
function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`;
}

export type Glyph =
  | NavIcon
  | "user"
  | "download"
  | "arrow-up-right"
  | "chevron-right"
  | "chevron-down"
  | "clock"
  | "file-list"
  | "nfc"
  | "target"
  | "sun"
  | "moon"
  | "monitor"
  | "logout"
  | "alert";

const PAW = [
  circle(5.6, 10.6, 1.9),
  circle(9.2, 5.9, 2),
  circle(14.8, 5.9, 2),
  circle(18.4, 10.6, 1.9),
  "M12 12.2c-3.1 0-5.6 2.6-5.6 5.2 0 1.7 1.3 2.7 2.9 2.7 1.2 0 1.7-.6 2.7-.6s1.5.6 2.7.6c1.6 0 2.9-1 2.9-2.7 0-2.6-2.5-5.2-5.6-5.2Z",
];

const USER = [circle(12, 8, 3.6), "M5 20.5c0-3.6 3.1-6.3 7-6.3s7 2.7 7 6.3"];

const PATHS: Record<Glyph, string[]> = {
  dashboard: ["M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z"],
  scan: [
    "M4 8.5V5a1 1 0 0 1 1-1h3.5M15.5 4H19a1 1 0 0 1 1 1v3.5M20 15.5V19a1 1 0 0 1-1 1h-3.5M8.5 20H5a1 1 0 0 1-1-1v-3.5M7.5 12h9",
  ],
  pets: PAW,
  owners: USER,
  user: USER,
  map: ["M9 4.5 3.5 6.5v13L9 17.5l6 2 5.5-2v-13L15 6.5l-6-2ZM9 4.5v13M15 6.5v13"],
  vaccinations: [
    "m17.5 3 3.5 3.5M16.5 7.5l3-3M18.5 9.5 9 19a1.2 1.2 0 0 1-1.7 0l-2.3-2.3a1.2 1.2 0 0 1 0-1.7L14.5 5.5M9.5 11l3.5 3.5M5 19l-2 2M13.5 4.5l6 6",
  ],
  tags: [
    "M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0l-7.2-7.2A2 2 0 0 1 2.8 12V4.8A2 2 0 0 1 4.8 2.8H12a2 2 0 0 1 1.4.6l7.2 7.2a2 2 0 0 1 0 2.8Z",
    circle(7.8, 7.8, 1.4),
  ],
  archive: [
    "M3.5 4.5h17v4h-17zM5.5 8.5v10a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-10M10 12.5h4",
  ],
  reports: [
    "M14 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8l-4.5-4.5ZM14 3.5V8h4.5M9 13h6M9 16.5h6",
  ],
  users: [
    circle(9, 8.2, 3.2),
    "M3 20c0-3.1 2.7-5.6 6-5.6s6 2.5 6 5.6M15.8 4.6a3.2 3.2 0 0 1 0 7.2M17.8 14.9c1.9.7 3.2 2.6 3.2 5.1",
  ],
  audit: [
    "M13.5 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h3.5M13.5 3.5V8h4.5M18 8v2.5",
    circle(16, 16, 2.8),
    "m18.1 18.1 2.4 2.4",
  ],
  search: [circle(10.8, 10.8, 6.3), "m15.4 15.4 4.6 4.6"],
  download: ["M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"],
  "arrow-up-right": ["M7 17 17 7M9 7h8v8"],
  "chevron-right": ["m9 6 6 6-6 6"],
  "chevron-down": ["m6 9 6 6 6-6"],
  clock: [circle(12, 12, 8.5), "M12 7.5V12l3 2"],
  "file-list": [
    "M7 3.5h10a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM9 8.5h6M9 12h6M9 15.5h4",
  ],
  nfc: ["M5.5 6.5v11l7-11v11", "M15.5 8.5a5 5 0 0 1 0 7M18.5 6a9 9 0 0 1 0 12"],
  target: [circle(12, 12, 8), circle(12, 12, 3)],
  sun: [
    circle(12, 12, 3.8),
    "M12 2.8v1.9M12 19.3v1.9M4.9 4.9l1.3 1.3M17.8 17.8l1.3 1.3M2.8 12h1.9M19.3 12h1.9M4.9 19.1l1.3-1.3M17.8 6.2l1.3-1.3",
  ],
  moon: ["M20 14.6A8 8 0 1 1 9.4 4a6.4 6.4 0 0 0 10.6 10.6Z"],
  monitor: [
    "M4 4.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1ZM9 20.5h6M12 16.5v4",
  ],
  logout: ["M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10.5"],
  alert: ["M12 4 2.8 19.5h18.4L12 4ZM12 10v4.2M12 17h.01"],
};

export function Icon({
  name,
  className = "",
  strokeWidth = 1.75,
  ...rest
}: { name: Glyph; className?: string; strokeWidth?: number } & Omit<
  SVGProps<SVGSVGElement>,
  "name" | "strokeWidth"
>) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...rest}
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
