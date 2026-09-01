import Link from "next/link";
import type { HTMLAttributes, ReactNode } from "react";
import type { RegistrationStatus, TagStatus, VaccinationStanding } from "@identipet/domain";

/**
 * Surface container.
 *
 * Forwards arbitrary div attributes so a Card that scrolls can carry
 * tabIndex/role/aria-label. A scroll container with no tab stop is unreachable
 * for a keyboard-only user, which axe flags as `scrollable-region-focusable`.
 */
export function Card({
  children,
  className = "",
  ...rest
}: { children: ReactNode; className?: string } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      className={`border-border-base bg-surface-raised rounded-xl border p-4 sm:p-5 ${className}`}
    >
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
        {description ? <p className="text-text-muted mt-1 text-sm">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}

type Tone = "neutral" | "success" | "warning" | "danger" | "info" | "primary";

const TONE_CLASSES: Record<Tone, string> = {
  neutral: "bg-surface-sunken text-text-muted border-border-base",
  success: "bg-success-soft text-success border-success/30",
  warning: "bg-warning-soft text-warning border-warning/30",
  danger: "bg-danger-soft text-danger border-danger/30",
  info: "bg-info-soft text-info border-info/30",
  primary: "bg-primary-soft text-primary border-primary/30",
};

export function Badge({
  tone = "neutral",
  children,
  ...rest
}: { tone?: Tone; children: ReactNode } & HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      {...rest}
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${TONE_CLASSES[tone]}`}
    >
      {children}
    </span>
  );
}

const REGISTRATION_TONE: Record<RegistrationStatus, Tone> = {
  draft: "neutral",
  pending: "warning",
  verified: "success",
  rejected: "danger",
};

const REGISTRATION_LABEL: Record<RegistrationStatus, string> = {
  draft: "Draft",
  pending: "Pending",
  verified: "Verified",
  rejected: "Rejected",
};

/**
 * The registration status badge.
 *
 * `data-registration-status` carries the raw status alongside the label so a
 * test can assert on the value rather than on the rendered markup. A test that
 * matched `">Verified<"` in raw HTML was checking the badge's exact tag shape,
 * and would have gone quietly green the first time the element gained an
 * attribute — which is exactly how a guarantee stops being one.
 */
export function RegistrationBadge({ status }: { status: RegistrationStatus }) {
  return (
    <Badge tone={REGISTRATION_TONE[status]} data-registration-status={status}>
      {REGISTRATION_LABEL[status]}
    </Badge>
  );
}

const STANDING_TONE: Record<VaccinationStanding, Tone> = {
  current: "success",
  due_soon: "warning",
  overdue: "danger",
  none: "neutral",
};

const STANDING_LABEL: Record<VaccinationStanding, string> = {
  current: "Up to date",
  due_soon: "Due soon",
  overdue: "Overdue",
  none: "No records",
};

export function VaccinationBadge({ standing }: { standing: VaccinationStanding }) {
  return <Badge tone={STANDING_TONE[standing]}>{STANDING_LABEL[standing]}</Badge>;
}

const TAG_TONE: Record<TagStatus, Tone> = {
  issued: "info",
  active: "success",
  replaced: "neutral",
  revoked: "danger",
};

const TAG_LABEL: Record<TagStatus, string> = {
  issued: "Issued, not verified",
  active: "Active",
  replaced: "Replaced",
  revoked: "Revoked",
};

export function TagBadge({ status }: { status: TagStatus }) {
  return <Badge tone={TAG_TONE[status]}>{TAG_LABEL[status]}</Badge>;
}

export function ButtonLink({
  href,
  children,
  variant = "primary",
}: {
  href: string;
  children: ReactNode;
  variant?: "primary" | "secondary";
}) {
  // min-h-11 (44px) is the one-handed field-use target, comfortably above the
  // WCAG 2.2 AA 2.5.8 minimum of 24px.
  const base =
    "inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-medium transition-colors";
  const styles =
    variant === "primary"
      ? "bg-primary text-primary-fg hover:bg-primary-hover"
      : "border border-border-strong bg-surface-raised text-text hover:bg-surface-sunken";

  return (
    <Link href={href} className={`${base} ${styles}`}>
      {children}
    </Link>
  );
}

/**
 * Label/value pair used throughout the detail screens.
 *
 * MUST be rendered inside a <dl>. It emits <dt>/<dd>, and orphaned outside a
 * definition list a screen reader loses the label-to-value relationship
 * entirely — axe reports it as `dlitem`, WCAG 1.3.1, serious. That is not
 * hypothetical: one usage on the pet detail page shipped this way and the
 * accessibility suite is what caught it.
 */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-text-subtle text-xs font-medium tracking-wide uppercase">{label}</dt>
      <dd className="mt-0.5 text-sm">{children ?? "—"}</dd>
    </div>
  );
}
