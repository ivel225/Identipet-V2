import Svg, { Path } from "react-native-svg";
import { useTheme } from "../use-theme";

/**
 * The shell's glyphs, drawn from the same path data the web app uses.
 *
 * The field app had no icons at all: the tab bar was five words, the register
 * rows had no affordance saying they lead somewhere, and the dashboard tiles
 * were numbers under labels. The console has a drawn set in all three places,
 * and their absence was the largest remaining difference between the two —
 * larger than any colour, because it changes the shape of every screen.
 *
 * The paths are COPIED from `apps/web/src/components/shell/icons.tsx`, on the
 * same 24-unit grid with the same 1.75 stroke, round caps and joins. Copied
 * rather than imported because that module is a React DOM component and this
 * one renders `react-native-svg` — but they are the same drawings, and a glyph
 * that drifts here is a glyph that no longer matches the console.
 *
 * `react-native-svg` is the one way to draw these on a phone. It is bundled in
 * Expo Go, so it costs no development build; the alternative — approximating
 * each glyph out of Views, or shipping PNGs at three densities — is how an
 * icon set stops looking like one.
 */

/** A circle as path data, so every glyph is simply a list of paths. */
function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`;
}

const PAW = [
  circle(5.6, 10.6, 1.9),
  circle(9.2, 5.9, 2),
  circle(14.8, 5.9, 2),
  circle(18.4, 10.6, 1.9),
  "M12 12.2c-3.1 0-5.6 2.6-5.6 5.2 0 1.7 1.3 2.7 2.9 2.7 1.2 0 1.7-.6 2.7-.6s1.5.6 2.7.6c1.6 0 2.9-1 2.9-2.7 0-2.6-2.5-5.2-5.6-5.2Z",
];

const USER = [circle(12, 8, 3.6), "M5 20.5c0-3.6 3.1-6.3 7-6.3s7 2.7 7 6.3"];

export type Glyph =
  | "dashboard"
  | "scan"
  | "pets"
  | "owners"
  | "map"
  | "tags"
  | "user"
  | "chevron-right"
  | "chevron-left"
  | "chevron-down"
  | "alert"
  | "clock"
  | "nfc"
  | "search";

const PATHS: Record<Glyph, string[]> = {
  dashboard: ["M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z"],
  scan: [
    "M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3",
  ],
  pets: PAW,
  owners: USER,
  user: USER,
  map: ["M9 4.5 3.5 6.5v13L9 17.5l6 2 5.5-2v-13L15 6.5l-6-2ZM9 4.5v13M15 6.5v13"],
  tags: ["M4 4h7l9 9-7 7-9-9V4Z", circle(8, 8, 1.4)],
  "chevron-right": ["m9 6 6 6-6 6"],
  "chevron-left": ["m15 6-6 6 6 6"],
  "chevron-down": ["m6 9 6 6 6-6"],
  alert: ["M12 4 2.8 19.5h18.4L12 4ZM12 10v4.2M12 17h.01"],
  clock: [circle(12, 12, 8.5), "M12 7.5V12l3 2"],
  nfc: ["M5.5 6.5v11l7-11v11", "M15.5 8.5a5 5 0 0 1 0 7M18.5 6a9 9 0 0 1 0 12"],
  search: [circle(10.8, 10.8, 6.3), "m15.4 15.4 4.6 4.6"],
};

/**
 * A glyph, taking a colour rather than inheriting one.
 *
 * The web's icons are `currentColor`, which React Native has no equivalent of:
 * there is no cascade, and a Text colour does not reach an Svg inside it. So
 * the colour is a prop, defaulting to the same subtle grey the web's icons
 * take in the places this app uses them.
 */
export function Icon({
  name,
  size = 22,
  color,
  strokeWidth = 1.75,
}: {
  name: Glyph;
  size?: number;
  color?: string;
  strokeWidth?: number;
}) {
  const theme = useTheme();

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {PATHS[name].map((d) => (
        <Path
          key={d}
          d={d}
          stroke={color ?? theme.color.textSubtle}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </Svg>
  );
}

/**
 * The product mark: the paw in its blue square, as the console's header draws
 * it.
 *
 * This replaces `assets/icon.png` in the header. The PNG is the launcher icon
 * — a fixed drawing at a fixed size with its own background baked in — and it
 * could not take the app's own primary colour or sit at the same optical
 * weight as the wordmark beside it. Drawn, it is the same mark in both apps.
 */
export function BrandMark({ size = 34 }: { size?: number }) {
  const theme = useTheme();

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {PAW.map((d) => (
        <Path
          key={d}
          d={d}
          stroke={theme.color.primaryFg}
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </Svg>
  );
}
