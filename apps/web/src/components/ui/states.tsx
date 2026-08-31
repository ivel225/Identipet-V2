import type { ReactNode } from "react";
import { ButtonLink, Card } from "./primitives";

/**
 * The shared non-happy-path states.
 *
 * Every list and detail screen is required to handle all of these — a blank
 * screen is never an acceptable answer to "there is nothing here", "you may
 * not see this", or "the network is gone".
 */

function Shell({
  icon,
  title,
  children,
  tone = "neutral",
}: {
  icon: string;
  title: string;
  children?: ReactNode;
  tone?: "neutral" | "danger" | "warning";
}) {
  const ring =
    tone === "danger"
      ? "border-danger/40"
      : tone === "warning"
        ? "border-warning/40"
        : "border-border-base";

  return (
    <Card className={`text-center ${ring}`}>
      <div aria-hidden="true" className="text-3xl">
        {icon}
      </div>
      <h2 className="mt-2 text-base font-semibold">{title}</h2>
      <div className="text-text-muted mx-auto mt-1 max-w-prose text-sm">{children}</div>
    </Card>
  );
}

export function EmptyState({
  title = "Nothing to show yet",
  description,
  action,
}: {
  title?: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Shell icon="📭" title={title}>
      {description ? <p>{description}</p> : null}
      {action ? <div className="mt-3 flex justify-center">{action}</div> : null}
    </Shell>
  );
}

export function NoResultsState({ query }: { query?: string }) {
  return (
    <Shell icon="🔍" title="No matches">
      <p>
        {query ? (
          <>
            Nothing matched <span className="text-text font-medium">“{query}”</span>. Check the
            spelling, or try a shorter search.
          </>
        ) : (
          "No records matched the current filters."
        )}
      </p>
    </Shell>
  );
}

export function PermissionDeniedState({ what = "this page" }: { what?: string }) {
  return (
    <Shell icon="🔒" title="You do not have access" tone="warning">
      <p>
        Your account does not have permission to view {what}. If you believe this is wrong, ask an
        administrator to review your role.
      </p>
      <div className="mt-3 flex justify-center">
        <ButtonLink href="/" variant="secondary">
          Back to dashboard
        </ButtonLink>
      </div>
    </Shell>
  );
}

export function ErrorState({
  title = "Something went wrong",
  description = "The request could not be completed. This has been logged.",
}: {
  title?: string;
  description?: ReactNode;
}) {
  return (
    <Shell icon="⚠️" title={title} tone="danger">
      <p>{description}</p>
    </Shell>
  );
}

export function OfflineState() {
  return (
    <Shell icon="📴" title="You are offline" tone="warning">
      <p>
        This screen needs a connection. Anything you have already saved is queued and will sync
        automatically once you are back online.
      </p>
    </Shell>
  );
}

/** Skeleton rows for list loading states. */
export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-live="polite" className="space-y-2">
      <span className="sr-only">Loading…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="border-border-base bg-surface-sunken h-16 animate-pulse rounded-xl border"
        />
      ))}
    </div>
  );
}
