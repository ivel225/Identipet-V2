import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { NavigationProgress } from "@/components/shell/navigation-progress";
import { redirect } from "next/navigation";
import { BottomNav, Sidebar } from "@/components/shell/app-nav";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { OfflineBanner } from "@/components/pwa/offline-banner";
import { DevRoleSwitcher } from "@/components/shell/dev-role-switcher";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { NAV_ITEMS } from "@/components/shell/navigation";
import { TagMark } from "@/components/ui/icons";
import { can, ROLE_LABELS } from "@identipet/domain";
import { getViewer } from "@/lib/session/viewer";
import { currentDeviceId } from "@/lib/session/device";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const viewer = await getViewer();

  if (!viewer) {
    /*
      Nobody is signed in, and in Supabase mode that is the ordinary state of a
      first visit rather than a fault.

      Redirect rather than render an explanation. Every route inside this
      layout is protected by RLS anyway, so an unauthenticated visitor would
      see a shell full of empty lists — which reads as "the register is empty"
      instead of "you are not signed in", and is the more alarming of the two.
    */
    /*
      A REVOKED device is told why, because being signed out with no
      explanation reads as a bug — and somebody who thinks the application is
      broken tries again rather than asking. The flag also gives the sign-in
      page the one chance it has to empty that phone's cached pages: nothing
      else runs on a device the server has stopped trusting.
    */
    const revoked = (await currentDeviceId()) !== null;
    redirect(revoked ? "/sign-in?revoked=1" : "/sign-in");
  }

  // Visibility filter only — every route re-checks entitlement server-side and
  // the data behind it is protected by RLS.
  const visibleItems = NAV_ITEMS.filter((item) => !item.capability || can(viewer, item.capability));

  // Items the five-slot mobile bottom bar has no room for; surfaced in the
  // header overflow menu so they are not unreachable on a phone.
  const secondaryItems = visibleItems.filter((item) => !item.primary);

  return (
    <div className="flex min-h-full flex-col">
      {/* Suspense: it reads the search params, which render only in the browser. */}
      <Suspense fallback={null}>
        <NavigationProgress />
      </Suspense>

      <header
        data-print="hide"
        className="border-border-base bg-surface-raised sticky top-0 z-30 border-b"
      >
        {/*
          flex-wrap is load-bearing, not cosmetic. At 375px the logo, overflow
          menu, role select and Switch button together need ~392px and pushed
          the whole document into horizontal scroll. Wrapping to a second row
          is the correct answer on a narrow screen.
        */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
          <Link
            href="/"
            className="group flex items-center gap-2.5 text-[0.9375rem] font-semibold tracking-tight"
          >
            <span className="bg-primary text-primary-fg shadow-resting grid size-8 place-items-center rounded-md">
              <TagMark size={17} />
            </span>
            IdentiPet
          </Link>

          <span className="text-text-muted ml-auto hidden text-xs sm:inline">
            {viewer.profile.displayName} · {ROLE_LABELS[viewer.role]}
          </span>

          {/*
            Overflow menu for items the mobile bottom bar cannot hold.

            The bottom bar is capped at five primary destinations to stay
            thumb-reachable, which left Reports, Audit and User Management
            unreachable on a phone entirely. This closes that gap. It is a
            <details> element rather than a scripted dropdown so it works
            before hydration and without JavaScript.
          */}
          {secondaryItems.length > 0 ? (
            <details className="relative ml-auto sm:ml-0 lg:hidden">
              <summary className="border-border-strong flex min-h-11 cursor-pointer list-none items-center rounded-lg border px-3 text-xs font-medium">
                More
              </summary>
              <ul className="border-border-base bg-surface-raised absolute right-0 z-40 mt-1 min-w-44 rounded-lg border py-1 shadow-lg">
                {secondaryItems.map((item) => (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className="hover:bg-surface-sunken flex min-h-11 items-center px-3 text-sm"
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <ThemeToggle />

          {/*
            Reachable from every page and by every role, unlike user
            management. Field Personnel cannot administer anybody and must
            still be able to replace a one-time password they were handed.
          */}
          <Link
            href="/account"
            className="border-border-strong hover:bg-surface-sunken flex min-h-11 items-center rounded-lg border px-3 text-xs font-medium"
          >
            Your account
          </Link>

          {viewer.isDevSession ? <DevRoleSwitcher current={viewer.role} /> : <SignOutButton />}
        </div>

        {viewer.isDevSession ? (
          <p
            role="status"
            className="border-warning/30 bg-warning-soft text-warning border-t px-4 py-1 text-center text-[11px] font-medium"
          >
            Local development session — not real authentication. Data shown is fixture data.
          </p>
        ) : null}
      </header>

      <OfflineBanner />

      <div className="flex flex-1">
        <Sidebar items={visibleItems} />

        <main id="main" className="min-w-0 flex-1 px-4 pt-5 pb-24 sm:px-6 lg:pb-8">
          <div className="mx-auto max-w-5xl">{children}</div>
        </main>
      </div>

      <BottomNav items={visibleItems} />
    </div>
  );
}
