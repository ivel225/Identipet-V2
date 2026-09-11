import Link from "next/link";
import { PawMark } from "@/components/ui/icons";

/**
 * The global fallback for URLs that do not belong to the application.
 *
 * This stays outside the authenticated route group: the `(app)` fallback
 * explains a missing *record*, while this one must also work before a user
 * has a session (for example, from a stale bookmark or a mistyped sign-in
 * link).
 */
export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[100dvh] max-w-md flex-col justify-center px-6 py-16">
      <div className="bg-surface-sunken text-text-subtle grid size-12 place-items-center rounded-full">
        <PawMark size={24} />
      </div>
      <h1 className="mt-4 text-xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-text-muted mt-2 text-sm leading-relaxed">
        This address does not point to an IdentiPet page. Check the link, or return to the sign-in
        screen to continue.
      </p>
      <div className="mt-5">
        <Link
          href="/sign-in"
          className="bg-primary-solid text-primary-fg shadow-resting hover:bg-primary-solid-hover inline-flex min-h-11 items-center justify-center rounded-md px-4 text-sm font-medium transition-[background-color,box-shadow,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.985]"
        >
          Go to sign in
        </Link>
      </div>
    </main>
  );
}
