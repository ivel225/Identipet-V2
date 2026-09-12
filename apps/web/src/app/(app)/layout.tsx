import { Suspense, type ReactNode } from "react";
import { redirect } from "next/navigation";
import { AccountMenu } from "@/components/shell/account-menu";
import { BottomNav, Brand, Sidebar, type ShellPerson } from "@/components/shell/app-nav";
import { DevRoleSwitcher } from "@/components/shell/dev-role-switcher";
import { Icon } from "@/components/shell/icons";
import { NAV_ITEMS } from "@/components/shell/navigation";
import { NavigationProgress } from "@/components/shell/navigation-progress";
import { OfflineBanner } from "@/components/pwa/offline-banner";
import { can, ROLE_LABELS, type UserRole } from "@identipet/domain";
import { getViewer } from "@/lib/session/viewer";
import { greetingName } from "@/lib/session/greeting-name";
import { deviceState } from "@/lib/session/device";

/** The role, short enough for the phone's account chip. */
const ROLE_SHORT: Record<UserRole, string> = {
  administrator: "Admin",
  veterinary_staff: "Staff",
  field_personnel: "Field",
};

/**
 * The application shell.
 *
 * On a desktop, two floating panels on the page: the sidebar — the mark, the
 * signed-in person with a greeting, every destination, Appearance — and the
 * content panel beside it. On a phone, a top bar with the account chip, the
 * page, and the five-slot bottom bar; the destinations the bar cannot hold and
 * the theme control are in the account menu.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const viewer = await getViewer();

  if (!viewer) {
    /*
      Nobody is signed in, and in Supabase mode that is the ordinary state of a
      first visit rather than a fault. Redirect rather than render a shell full
      of empty lists, which reads as "the register is empty" instead of "you
      are not signed in".

      A REVOKED device is told why, because being signed out with no
      explanation reads as a bug. The flag also gives the sign-in page the one
      chance it has to empty that phone's cached pages.

      ASKED, rather than assumed from the presence of a device cookie. That
      assumption said "an administrator revoked it" to every signed-out browser
      carrying one — including a lapsed session and a local database reset out
      from under somebody — which accuses a person of an act nobody performed
      and sends the reader looking for them. Only a device the register says
      was revoked gets the sentence.
    */
    redirect((await deviceState()) === "revoked" ? "/sign-in?revoked=1" : "/sign-in");
  }

  // Visibility filter only — every route re-checks entitlement server-side and
  // the data behind it is protected by RLS.
  const visibleItems = NAV_ITEMS.filter((item) => !item.capability || can(viewer, item.capability));

  // Destinations the five-slot bottom bar has no room for, surfaced in the
  // phone's account menu so they are not unreachable on a phone.
  const secondaryItems = visibleItems.filter((item) => !item.primary);

  const name = viewer.profile.displayName;
  const person: ShellPerson = {
    name,
    firstName: greetingName(name),
    roleLabel: ROLE_LABELS[viewer.role],
    roleShort: ROLE_SHORT[viewer.role],
    showSignOut: !viewer.isDevSession,
  };

  return (
    <div className="flex min-h-full flex-col lg:flex-row lg:gap-4 lg:p-4">
      {/* Suspense: it reads the search params, which render only in the browser. */}
      <Suspense fallback={null}>
        <NavigationProgress />
      </Suspense>

      {/*
        The phone's top bar. `flex-wrap` is not needed any more: the mark and
        one chip fit at 320px, which the old header — logo, overflow menu, theme
        control, account link and role switcher side by side — did not.
      */}
      <header
        data-print="hide"
        className="border-border-base bg-surface sticky top-0 z-30 flex items-center gap-3 border-b px-4 py-2.5 lg:hidden"
      >
        <Brand />
        <div className="ml-auto">
          <AccountMenu
            variant="chip"
            name={person.name}
            roleShort={person.roleShort}
            showSignOut={person.showSignOut}
            items={secondaryItems}
          />
        </div>
      </header>

      <Sidebar items={visibleItems} person={person} />

      <main
        id="main"
        className="min-w-0 flex-1 px-4 pt-5 pb-28 sm:px-6 lg:min-h-[calc(100dvh-2rem)] lg:rounded-[1.25rem] lg:border lg:border-[var(--border)] lg:bg-[color-mix(in_srgb,var(--surface-raised)_55%,var(--surface))] lg:px-8 lg:pt-7 lg:pb-8"
      >
        <div className="mx-auto max-w-6xl">
          {viewer.isDevSession ? (
            <div className="border-warning/40 bg-warning-soft mb-5 flex flex-col gap-3 rounded-2xl border px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:py-2.5">
              <p
                role="status"
                className="text-warning flex min-w-0 flex-1 items-start gap-2.5 text-sm font-medium sm:items-center"
              >
                <Icon name="alert" className="mt-0.5 size-4.5 shrink-0 sm:mt-0" />
                Local development session — not real authentication. Data shown is fixture data.
              </p>
              <DevRoleSwitcher current={viewer.role} />
            </div>
          ) : null}

          <OfflineBanner />
          {children}
        </div>
      </main>

      <BottomNav items={visibleItems} />
    </div>
  );
}
