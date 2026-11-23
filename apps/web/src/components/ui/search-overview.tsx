"use client";

import Link from "next/link";
import { useEffect } from "react";
import { Card } from "@/components/ui/primitives";
import { updateRecentActivity, useRecentActivity } from "@/components/auth/recent-activity";
import {
  clearRecentActivity,
  readRecentSearches,
  rememberSearch,
} from "@/lib/session/recent-activity";

const QUICK_LINKS = [
  { href: "/owners", label: "Owners" },
  { href: "/pets", label: "Pets" },
  { href: "/scan", label: "Scan a tag" },
  { href: "/#quick-actions", label: "Vaccinations due" },
] as const;

const chip =
  "border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3 text-sm";

export function SearchOverview({ profileId, term }: { profileId: string; term: string }) {
  useEffect(() => {
    if (term) updateRecentActivity((storage) => rememberSearch(storage, profileId, term));
  }, [profileId, term]);

  const searches = readRecentSearches(useRecentActivity("search", profileId));
  if (term) return null;

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Card>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Recent searches</h2>
          {searches.length ? (
            <button
              type="button"
              className="text-primary min-h-11 px-2 text-sm hover:underline"
              onClick={() =>
                updateRecentActivity((storage) =>
                  clearRecentActivity(storage, { kind: "search", profileId }),
                )
              }
            >
              Clear
            </button>
          ) : null}
        </div>
        {searches.length ? (
          <ul className="mt-2 flex flex-wrap gap-2">
            {searches.map((search) => (
              <li key={search}>
                <Link
                  className={chip + " break-all"}
                  href={`/search?${new URLSearchParams({ q: search })}`}
                  prefetch={false}
                >
                  {search}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-text-muted mt-2 text-sm">No recent searches.</p>
        )}
      </Card>
      <Card>
        <h2 className="text-sm font-semibold">Go to</h2>
        <ul className="mt-2 flex flex-wrap gap-2">
          {QUICK_LINKS.map(({ href, label }) => (
            <li key={href}>
              <Link className={chip} href={href}>
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
