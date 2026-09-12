import type { SVGProps } from "react";

/**
 * The icon set.
 *
 * Hand-drawn rather than pulled from a library, for two reasons. The set is
 * seven glyphs, so a dependency would ship several hundred to render seven.
 * And every one of these replaced an emoji — a paw, a mailbox, a padlock —
 * which rendered as a different picture on every platform, sat at a different
 * baseline in every browser, and could not take the surrounding text colour.
 *
 * House rules, so they read as one family:
 *   - 24x24 box, 1.5 stroke, round caps and joins
 *   - `currentColor` only, so a glyph inherits its context's contrast
 *   - decorative by default: `aria-hidden`, because every one of these sits
 *     beside a text label that already carries the meaning
 */

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 24, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

/** The product mark: a collar tag. The whole system hangs off one of these. */
export function TagMark(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0l-7.2-7.2A2 2 0 0 1 2.8 12V4.8A2 2 0 0 1 4.8 2.8H12a2 2 0 0 1 1.4.6l7.2 7.2a2 2 0 0 1 0 2.8Z" />
      <circle cx="7.8" cy="7.8" r="1.6" />
    </Icon>
  );
}

/** An animal record. Four toes and a pad — legible at 16px, unlike a photo. */
export function PawMark(props: IconProps) {
  return (
    <Icon {...props}>
      <ellipse cx="6.2" cy="10.2" rx="1.9" ry="2.4" />
      <ellipse cx="10.6" cy="6.8" rx="1.9" ry="2.5" />
      <ellipse cx="15.4" cy="6.8" rx="1.9" ry="2.5" />
      <ellipse cx="18.8" cy="10.8" rx="1.9" ry="2.3" />
      <path d="M12.5 13.4c2.6 0 4.8 1.9 4.8 4.1 0 1.6-1.3 2.6-3 2.6-1 0-1.4-.4-2.4-.4s-1.4.4-2.4.4c-1.7 0-3-1-3-2.6 0-2.2 2.2-4.1 4.8-4.1Z" />
    </Icon>
  );
}

/** Nothing here yet — an open, empty tray rather than a sad face. */
export function EmptyTrayMark(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 13.5h4l1.2 2.2h7.6L17 13.5h4" />
      <path d="M3 13.5 5.6 5.6A1.6 1.6 0 0 1 7.1 4.5h9.8a1.6 1.6 0 0 1 1.5 1.1L21 13.5v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </Icon>
  );
}

/** No results for a search — distinct from nothing existing at all. */
export function SearchMark(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m20 20-4.6-4.6" />
    </Icon>
  );
}

/** Not permitted. A closed padlock, never a red cross. */
export function LockMark(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="4.5" y="10.5" width="15" height="9.5" rx="2" />
      <path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7" />
      <path d="M12 14.4v2.2" />
    </Icon>
  );
}

/** Offline. A signal tower with the transmission struck through. */
export function OfflineMark(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 15.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z" />
      <path d="M7.8 17.7a6 6 0 0 1-.6-8" />
      <path d="M16.2 9.7a6 6 0 0 1 .3 7.6" />
      <path d="m3.5 3.5 17 17" />
    </Icon>
  );
}

/** Something went wrong, and it is worth reading. */
export function AlertMark(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10.3 3.9 2.5 17.4A2 2 0 0 0 4.2 20.4h15.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.2v4" />
      <path d="M12 16.6h.01" />
    </Icon>
  );
}

/** Row affordance: this line goes somewhere. */
export function ChevronRightMark(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />
    </Icon>
  );
}

export function ChevronLeftMark(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M14.5 5.5 8 12l6.5 6.5" />
    </Icon>
  );
}
