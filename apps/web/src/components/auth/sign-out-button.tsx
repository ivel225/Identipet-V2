import { signOut } from "@/app/actions/auth";

/**
 * Sign out.
 *
 * A form posting to a Server Action rather than a link, because signing out
 * changes state. A GET that ends a session is a session any prefetcher, link
 * scanner or over-eager browser can end for you — and Next prefetches links in
 * the viewport by default, so a sign-out link in the header would be a
 * sign-out that happens on hover.
 *
 * Rendered only for a real session; the fixture-backed development session has
 * the role switcher in this position instead, and nothing to sign out of.
 */
export function SignOutButton() {
  return (
    <form action={signOut}>
      <button
        type="submit"
        className="border-border-strong hover:bg-surface-sunken flex min-h-11 items-center rounded-lg border px-3 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
      >
        Sign out
      </button>
    </form>
  );
}
