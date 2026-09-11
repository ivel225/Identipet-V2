"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Icon } from "./icons";
import type { NavItem } from "./navigation";
import { ThemeToggle } from "./theme-toggle";

/**
 * The account menu: who is signed in, and the things that belong to them.
 *
 * Two triggers for one menu. On a phone it is the chip in the top bar — the
 * person's initial, role and first name — and the menu carries the theme
 * control and every destination the five-slot bottom bar has no room for, so
 * nothing is unreachable on a phone. On a desktop it is the chevron on the
 * sidebar's profile card, and holds only Account and Sign out, because the
 * sidebar already lists every destination and the Appearance panel sits below.
 *
 * A disclosure, not an ARIA menu: a button with `aria-expanded` over a panel
 * of ordinary links and a form. The ARIA menu pattern promises arrow-key
 * roving focus, and a panel that merely claims to be a menu is worse than one
 * that honestly is a group of links.
 *
 * It closes on Escape (handing focus back to the button), on a press outside
 * it, and on navigation — the panel belongs to the page it was opened on.
 */
export function AccountMenu({
  variant,
  name,
  roleShort,
  showSignOut,
  items = [],
}: {
  variant: "chip" | "sidebar";
  name: string;
  roleShort: string;
  /** False in the development session, which has nothing to sign out of. */
  showSignOut: boolean;
  /** Destinations to list in the menu. The phone passes the overflow. */
  items?: NavItem[];
}) {
  const pathname = usePathname();
  // Open ON a path: navigating anywhere else closes it without an effect.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;

  const menuId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpenOn(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpenOn(null);
      buttonRef.current?.focus();
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const initial = name.trim().charAt(0).toUpperCase() || "?";
  const firstName = name.trim().split(/\s+/)[0] ?? name;

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label="Account menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpenOn(open ? null : pathname)}
        className={
          variant === "chip"
            ? "border-border-base bg-surface-raised hover:bg-surface-sunken flex min-h-11 items-center gap-2.5 rounded-full border py-1 pr-3.5 pl-1 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
            : "border-border-base text-text-muted hover:bg-surface-sunken hover:text-text grid size-10 place-items-center rounded-xl border transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
        }
      >
        {variant === "chip" ? (
          <>
            <span
              aria-hidden="true"
              className="bg-primary-solid text-primary-fg grid size-9 place-items-center rounded-full text-sm font-semibold"
            >
              {initial}
            </span>
            <span aria-hidden="true" className="flex flex-col items-start gap-1 leading-none">
              <span className="border-border-strong text-text-muted rounded border px-1 py-0.5 text-[0.625rem] font-semibold tracking-[0.08em] uppercase">
                {roleShort}
              </span>
              <span className="text-xs font-semibold tracking-[0.04em] uppercase">{firstName}</span>
            </span>
          </>
        ) : (
          <Icon
            name="chevron-down"
            className={`size-4 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          />
        )}
      </button>

      {open ? (
        <div
          id={menuId}
          className="border-border-base bg-surface-raised shadow-lifted absolute top-full right-0 z-50 mt-2 w-64 rounded-2xl border p-2"
        >
          {variant === "chip" ? (
            <div className="px-1 pt-1 pb-2">
              <ThemeToggle />
            </div>
          ) : null}

          <Link
            href="/account"
            className="hover:bg-surface-sunken flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-sm font-medium"
          >
            <Icon name="user" className="text-text-subtle size-4.5" />
            Your account
          </Link>

          {items.length > 0 ? (
            <ul className="border-border-base mt-1 border-t pt-1">
              {items.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={pathname.startsWith(item.href) ? "page" : undefined}
                    className="hover:bg-surface-sunken aria-[current=page]:text-primary flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-sm font-medium"
                  >
                    <Icon name={item.icon} className="text-text-subtle size-4.5" />
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}

          {showSignOut ? (
            <div className="border-border-base mt-1 border-t pt-1">
              <SignOutButton inMenu />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
