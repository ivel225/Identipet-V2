/**
 * The dashboard's collar: a band, its buckle loop, and a round tag with a paw.
 *
 * Line work in `currentColor`, so it takes the accent it is placed in and
 * follows the theme; the glow is a CSS drop-shadow on the element, not baked
 * into the drawing. Purely decorative — the card it sits in says what it is.
 */
export function CollarIllustration({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 200 172"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {/* The band, seen from a little above: its top face and its depth. */}
      <ellipse cx="100" cy="46" rx="78" ry="25" />
      <ellipse cx="100" cy="46" rx="65" ry="17" strokeOpacity="0.5" />
      <path d="M22 46v14c0 13.8 34.9 25 78 25s78-11.2 78-25V46" />

      {/* The buckle loop the tag hangs from. */}
      <rect x="91" y="78" width="18" height="15" rx="4.5" />
      <circle cx="100" cy="104" r="7" />

      {/* The tag. */}
      <circle cx="100" cy="140" r="29" />
      <circle cx="100" cy="140" r="23" strokeOpacity="0.45" />

      {/* A paw, filled, so it reads at the size the card shows it. */}
      <g fill="currentColor" stroke="none">
        <ellipse cx="88.5" cy="132" rx="3.6" ry="4.5" />
        <ellipse cx="96" cy="125.5" rx="3.7" ry="4.7" />
        <ellipse cx="104" cy="125.5" rx="3.7" ry="4.7" />
        <ellipse cx="111.5" cy="132" rx="3.6" ry="4.5" />
        <path d="M100 136.5c-6.3 0-11 4.8-11 9.4 0 3.1 2.5 4.8 5.5 4.8 2.3 0 3.3-1 5.5-1s3.2 1 5.5 1c3 0 5.5-1.7 5.5-4.8 0-4.6-4.7-9.4-11-9.4Z" />
      </g>
    </svg>
  );
}
