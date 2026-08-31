/**
 * Mobile design tokens.
 *
 * Values are kept in step with the web app's CSS custom properties in
 * apps/web/src/app/globals.css. They are duplicated rather than shared because
 * the two platforms have genuinely different styling systems — Tailwind CSS
 * variables cannot be consumed by React Native's StyleSheet — and inventing an
 * abstraction over both would cost more than it saves at this size.
 *
 * If these drift far enough to matter, the fix is a design-token package that
 * generates both, not a runtime shim.
 */
export const theme = {
  color: {
    surface: "#f8fafc",
    surfaceRaised: "#ffffff",
    surfaceSunken: "#f1f5f9",
    border: "#e2e8f0",
    borderStrong: "#cbd5e1",

    text: "#0f172a",
    textMuted: "#475569",
    textSubtle: "#64748b",

    primary: "#0f766e",
    primaryFg: "#ffffff",
    primarySoft: "#ccfbf1",

    success: "#15803d",
    successSoft: "#dcfce7",
    warning: "#b45309",
    warningSoft: "#fef3c7",
    danger: "#b91c1c",
    dangerSoft: "#fee2e2",
  },
  space: (n: number) => n * 4,
  radius: { sm: 8, md: 12, lg: 16 },
  /** Minimum one-handed touch target, matching the web app. */
  touchTarget: 44,
} as const;
