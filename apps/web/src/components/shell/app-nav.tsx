"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AccountMenu } from "./account-menu";
import { Icon } from "./icons";
import type { NavItem } from "./navigation";
import { ThemeToggle } from "./theme-toggle";

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Who is signed in, as the shell shows it. Resolved on the server. */
export interface ShellPerson {
  name: string;
  firstName: string;
  roleLabel: string;
  roleShort: string;
  showSignOut: boolean;
}

/** The product mark and name: a paw on the accent. */
export function Brand() {
  return (
    <Link
      href="/"
      className="flex items-center gap-2.5 rounded-lg text-[0.9375rem] font-semibold tracking-tight"
    >
      <span className="bg-primary-solid text-primary-fg grid size-9 place-items-center rounded-[0.625rem]">
        {/* Filled, not outlined: at this size an outline paw reads as a beetle. */}
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
          className="size-5"
          fill="currentColor"
        >
          <ellipse cx="5.4" cy="10.4" rx="2.1" ry="2.6" transform="rotate(-20 5.4 10.4)" />
          <ellipse cx="9.3" cy="5.4" rx="2.2" ry="2.8" transform="rotate(-6 9.3 5.4)" />
          <ellipse cx="14.7" cy="5.4" rx="2.2" ry="2.8" transform="rotate(6 14.7 5.4)" />
          <ellipse cx="18.6" cy="10.4" rx="2.1" ry="2.6" transform="rotate(20 18.6 10.4)" />
          <path d="M12 11.4c-3.4 0-6.1 2.9-6.1 5.8 0 1.9 1.4 3.1 3.2 3.1 1.3 0 1.9-.7 2.9-.7s1.6.7 2.9.7c1.8 0 3.2-1.2 3.2-3.1 0-2.9-2.7-5.8-6.1-5.8Z" />
        </svg>
      </span>
      IdentiPet
    </Link>
  );
}

/**
 * The desktop sidebar: the mark, who is signed in with a greeting, every
 * destination, and the Appearance panel. Hidden below `lg`, where the phone's
 * top bar and bottom bar take over.
 *
 * It floats as a panel of its own beside the content panel rather than running
 * edge to edge, and it is sticky, so the navigation stays in reach on a long
 * register without the page scrolling it away.
 */
export function Sidebar({ items, person }: { items: NavItem[]; person: ShellPerson }) {
  const pathname = usePathname();
  const initial = person.name.trim().charAt(0).toUpperCase() || "?";

  return (
    <aside data-print="hide" className="hidden w-64 shrink-0 lg:block">
      {/*
        Sticky inside a column that stretches with the page, at its natural
        height. A fixed viewport height clipped the last destinations on a
        720px laptop screen, with nothing to say there was more below.
      */}
      <div className="border-border-base sticky top-4 flex flex-col gap-4 rounded-[1.25rem] border bg-[color-mix(in_srgb,var(--surface-raised)_55%,var(--surface))] p-4">
        <div className="px-1 pt-1">
          <Brand />
        </div>

        <div className="border-border-base bg-surface-raised rounded-2xl border p-3.5">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="bg-primary-solid text-primary-fg grid size-10 shrink-0 place-items-center rounded-full text-base font-semibold"
            >
              {initial}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{person.name}</p>
              <p className="text-text-subtle truncate text-xs">{person.roleLabel}</p>
            </div>
            <AccountMenu
              variant="sidebar"
              name={person.name}
              roleShort={person.roleShort}
              showSignOut={person.showSignOut}
            />
          </div>
          <p className="mt-4 text-[1.625rem] leading-[1.15] font-semibold tracking-tight">
            Good day,
            <br />
            {person.firstName}
          </p>
        </div>

        <nav aria-label="Main">
          <ul className="space-y-1">
            {items.map((item) => {
              const active = isActive(pathname, item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`group flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                      active
                        ? "bg-primary-soft text-primary"
                        : "text-text-muted hover:bg-surface-sunken hover:text-text"
                    }`}
                  >
                    <Icon
                      name={item.icon}
                      className={`size-5 shrink-0 ${active ? "" : "opacity-80 group-hover:opacity-100"}`}
                    />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="border-border-base bg-surface-raised rounded-2xl border p-3">
          <p className="text-text-subtle mb-2 px-1 text-xs font-medium">Appearance</p>
          <ThemeToggle variant="tiles" />
        </div>
      </div>
    </aside>
  );
}

/**
 * The phone's bottom bar. Field personnel use this one-handed, so targets are
 * at least 52px tall and there are at most five; everything else is in the
 * account menu. The current destination is a filled pill, not tinted text,
 * because it is read at a glance in daylight.
 */
export function BottomNav({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const visible = items.filter((i) => i.primary).slice(0, 5);

  return (
    <nav
      aria-label="Main"
      data-print="hide"
      className="border-border-base bg-surface-raised fixed inset-x-0 bottom-0 z-40 border-t pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      <ul className="flex gap-1 px-2 py-1.5">
        {visible.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <li key={item.href} className="flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-[3.25rem] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                  active ? "bg-primary-soft text-primary" : "text-text-subtle hover:text-text"
                }`}
              >
                <Icon name={item.icon} className="size-5" />
                {item.shortLabel}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
