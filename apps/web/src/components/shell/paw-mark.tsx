/**
 * The mark, on its own.
 *
 * Lives apart from `Brand` because the sign-in page needs the glyph without
 * the link around it: a "go to the dashboard" link on the page that exists
 * because you cannot reach the dashboard is a loop. Sharing the drawing rather
 * than copying it keeps the two from drifting — a paw that differs by a few
 * degrees between the shell and the sign-in page is the kind of thing nobody
 * reports and everybody notices.
 */
export function PawMark({ className = "size-5" }: { className?: string }) {
  return (
    /* Filled, not outlined: at this size an outline paw reads as a beetle. */
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className={className}
      fill="currentColor"
    >
      <ellipse cx="5.4" cy="10.4" rx="2.1" ry="2.6" transform="rotate(-20 5.4 10.4)" />
      <ellipse cx="9.3" cy="5.4" rx="2.2" ry="2.8" transform="rotate(-6 9.3 5.4)" />
      <ellipse cx="14.7" cy="5.4" rx="2.2" ry="2.8" transform="rotate(6 14.7 5.4)" />
      <ellipse cx="18.6" cy="10.4" rx="2.1" ry="2.6" transform="rotate(20 18.6 10.4)" />
      <path d="M12 11.4c-3.4 0-6.1 2.9-6.1 5.8 0 1.9 1.4 3.1 3.2 3.1 1.3 0 1.9-.7 2.9-.7s1.6.7 2.9.7c1.8 0 3.2-1.2 3.2-3.1 0-2.9-2.7-5.8-6.1-5.8Z" />
    </svg>
  );
}
