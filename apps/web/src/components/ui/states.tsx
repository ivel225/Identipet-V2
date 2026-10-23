import type { ReactNode } from "react";
import { ButtonLink, Card } from "./primitives";
import { AlertMark, EmptyTrayMark, LockMark, OfflineMark, SearchMark } from "./icons";
import type { ComponentType, SVGProps } from "react";

/**
 * The shared non-happy-path states.
 *
 * Every list and detail screen is required to handle all of these — a blank
 * screen is never an acceptable answer to "there is nothing here", "you may
 * not see this", or "the network is gone".
 */

/**
 * The shared frame for every non-happy-path state.
 *
 * The glyph sits in a tinted disc rather than floating loose, so the block has
 * a centre of gravity and does not read as a stray character. It is drawn in
 * the tone's own colour, which is also carried by the border — but the title
 * always says what happened in words, because colour alone is not a message.
 */
function Shell({
  icon: Glyph,
  title,
  children,
  tone = "neutral",
  pageHeading = false,
}: {
  icon: ComponentType<SVGProps<SVGSVGElement> & { size?: number }>;
  title: string;
  children?: ReactNode;
  tone?: "neutral" | "danger" | "warning";
  /** The state IS the page (no page header above it), so its title is the h1. */
  pageHeading?: boolean;
}) {
  const Heading = pageHeading ? "h1" : "h2";
  const ring =
    tone === "danger"
      ? "border-danger/35"
      : tone === "warning"
        ? "border-warning/35"
        : "border-border-base";

  const disc =
    tone === "danger"
      ? "bg-danger-soft text-danger"
      : tone === "warning"
        ? "bg-warning-soft text-warning"
        : "bg-surface-sunken text-text-subtle";

  return (
    <Card className={`px-6 py-10 text-center ${ring}`}>
      <div className={`mx-auto grid size-11 place-items-center rounded-full ${disc}`}>
        <Glyph size={22} />
      </div>
      <Heading className="mt-4 text-base font-semibold tracking-tight">{title}</Heading>
      <div className="text-text-muted mx-auto mt-1.5 max-w-[52ch] text-sm leading-relaxed">
        {children}
      </div>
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
    <Shell icon={EmptyTrayMark} title={title}>
      {description ? <p>{description}</p> : null}
      {action ? <div className="mt-3 flex justify-center">{action}</div> : null}
    </Shell>
  );
}

export function NoResultsState({ query }: { query?: string }) {
  return (
    <Shell icon={SearchMark} title="No matches">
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
    // Every caller returns this in place of the whole page, so it carries the page's h1.
    <Shell icon={LockMark} title="You do not have access" tone="warning" pageHeading>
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
    <Shell icon={AlertMark} title={title} tone="danger">
      <p>{description}</p>
    </Shell>
  );
}

export function OfflineState() {
  return (
    <Shell icon={OfflineMark} title="You are offline" tone="warning">
      <p>
        This screen needs a connection. Anything you have already saved is queued and will sync
        automatically once you are back online.
      </p>
    </Shell>
  );
}

/**
 * Placeholder rows while a register loads.
 *
 * Shaped like the list it stands in for — one bordered container, ruled rows,
 * a title bar and a shorter detail bar — rather than a stack of grey blocks.
 * A skeleton that does not match what arrives produces a visible jump at the
 * moment the content lands, which is worse than showing nothing: it reads as
 * the layout breaking rather than as loading finishing.
 *
 * The bars are deliberately uneven. Records have names of different lengths,
 * and a column of identical bars looks like a progress indicator instead of
 * like the shape of the thing being fetched.
 */
export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  const widths = ["w-40", "w-52", "w-32", "w-48", "w-36"];

  return (
    <Card className="!p-0" elevation="resting">
      <div aria-busy="true" aria-live="polite" className="divide-border-base divide-y">
        <span className="sr-only">Loading…</span>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-3.5">
            <div className="min-w-0 flex-1 space-y-2">
              <div
                className={`bg-surface-sunken h-3.5 animate-pulse rounded-xs ${widths[i % widths.length]}`}
              />
              <div className="bg-surface-sunken h-3 w-64 max-w-full animate-pulse rounded-xs" />
            </div>
            <div className="bg-surface-sunken size-3.5 shrink-0 animate-pulse rounded-xs" />
          </div>
        ))}
      </div>
    </Card>
  );
}
