"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./icons";
import type { NavItem } from "./navigation";

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Desktop sidebar. Hidden below `lg`, where the bottom bar takes over. */
export function Sidebar({ items }: { items: NavItem[] }) {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Main"
      data-print="hide"
      className="border-border-base bg-surface-raised hidden w-60 shrink-0 border-r lg:block"
    >
      <ul className="sticky top-0 space-y-0.5 p-3">
        {items.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                /*
                  The active item is a filled bar, not tinted text. Tinted text
                  alone loses at a glance against five other rows of the same
                  weight, and this is read peripherally while someone is
                  already reading something else on the page.

                  A 2px rail on the left edge does the locating; the fill does
                  the rest. Both, because either alone is easy to miss on a
                  laptop screen in a lit clinic.
                */
                className={`group relative flex min-h-10 items-center gap-3 rounded-md py-2 pr-3 pl-3.5 text-sm font-medium transition-[background-color,color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                  active
                    ? "bg-primary-soft text-primary"
                    : "text-text-muted hover:bg-surface-sunken hover:text-text"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`bg-primary absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-full transition-opacity duration-150 ${
                    active ? "opacity-100" : "opacity-0"
                  }`}
                />
                <Icon
                  name={item.icon}
                  className={`h-[18px] w-[18px] shrink-0 transition-opacity ${
                    active ? "opacity-100" : "opacity-70 group-hover:opacity-100"
                  }`}
                />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * Mobile bottom bar. Field personnel use this one-handed, so targets are a
 * minimum of 44px tall and capped at five items.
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
      <ul className="flex">
        {visible.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <li key={item.href} className="flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-[3.25rem] flex-col items-center justify-center gap-0.5 px-1 py-2 text-[11px] font-medium ${
                  active ? "text-primary" : "text-text-subtle"
                }`}
              >
                <Icon name={item.icon} className="h-5 w-5" />
                {item.shortLabel}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
