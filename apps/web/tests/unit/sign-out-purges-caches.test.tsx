import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { activitySnapshot, rememberLookup, rememberSearch } from "@/lib/session/recent-activity";

/**
 * Signing out must take the offline caches with it.
 *
 * The service worker caches every page a person NAVIGATES to. On this
 * application that means `/owners/<id>` and `/pets/<id>` — household names,
 * contact numbers, barangays — held in the browser's Cache Storage. Ending the
 * session does not touch them: the cookie goes, the server refuses the next
 * request, and offline the worker still serves the copies it kept. On a shared
 * field phone that is the previous officer's register, readable by whoever
 * picks it up.
 *
 * `purgeOfflineCaches` was written for exactly this and its own comment says
 * "Call on sign-out and on device revocation". It was then never called from
 * anywhere — a mechanism, a documented reason to use it, and no caller.
 *
 * ## Why this is a unit test and not an end-to-end one
 *
 * The two halves cannot be in the same running system today. The worker only
 * registers in a production build, and the end-to-end suite's production
 * project runs on fixtures — where there is no session, so `SignOutButton` is
 * never rendered at all and the role switcher takes its place. A test that
 * exercised both would need a production build pointed at PostgreSQL, which is
 * not a configuration the suite has.
 *
 * So this asserts the wiring, which is the part that was missing, and says
 * plainly that it does not observe a cache actually being emptied.
 */

const purgeOfflineCaches = vi.fn(async () => {});
const signOut = vi.fn(async () => {});

vi.mock("@/components/pwa/service-worker", () => ({
  purgeOfflineCaches: () => purgeOfflineCaches(),
}));

vi.mock("@/app/actions/auth", () => ({
  signOut: () => signOut(),
}));

const { SignOutButton } = await import("@/components/auth/sign-out-button");

describe("signing out", () => {
  beforeEach(() => {
    purgeOfflineCaches.mockClear();
    signOut.mockClear();
    purgeOfflineCaches.mockImplementation(async () => {});
  });

  it("clears the offline caches", async () => {
    render(<SignOutButton />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(purgeOfflineCaches).toHaveBeenCalledTimes(1);
  });

  it("still signs out", async () => {
    render(<SignOutButton />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("clears the tab's account histories before the session ends", async () => {
    rememberSearch(sessionStorage, "officer", "Test household");
    rememberLookup(sessionStorage, "officer", "typed", "123", { result: "unknown" });
    expect(activitySnapshot(sessionStorage, "search", "officer")).not.toBe("[]");
    expect(activitySnapshot(sessionStorage, "lookup", "officer")).not.toBe("[]");

    signOut.mockImplementationOnce(async () => {
      expect(activitySnapshot(sessionStorage, "search", "officer")).toBe("[]");
      expect(activitySnapshot(sessionStorage, "lookup", "officer")).toBe("[]");
    });
    render(<SignOutButton />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  /**
   * Order matters, and not as a stylistic preference.
   *
   * The action redirects. Work started in a handler that is about to navigate
   * is work that may not finish, so a purge fired after the action is a purge
   * that sometimes does not happen — and the failure is invisible, because the
   * page has already changed.
   */
  it("clears them BEFORE the session ends, because the action redirects", async () => {
    const order: string[] = [];
    purgeOfflineCaches.mockImplementation(async () => {
      order.push("purge");
    });
    signOut.mockImplementation(async () => {
      order.push("signOut");
    });

    render(<SignOutButton />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(order).toEqual(["purge", "signOut"]);
  });

  /**
   * Being unable to sign out is worse than a cache outliving the session.
   *
   * Cache Storage genuinely refuses in a private window and in a browser with
   * site data blocked, and somebody handing over a shared phone must still be
   * able to end their session.
   */
  it("signs out anyway when the caches cannot be cleared", async () => {
    purgeOfflineCaches.mockImplementation(async () => {
      throw new Error("storage refused");
    });

    render(<SignOutButton />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
