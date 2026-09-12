import Link from "next/link";
import { ChevronLeftMark } from "./icons";
import type { HTMLAttributes, ReactNode } from "react";
import {
  pilotDateOf,
  type RegistrationStatus,
  type TagStatus,
  type VaccinationStanding,
} from "@identipet/domain";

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
  elevation = "resting",
  ...rest
}: {
  children: ReactNode;
  className?: string;
  /**
   * `flat` for a panel that sits IN the page — most of them. `resting` for one
   * that should read as a distinct object. `lifted` only where elevation means
   * something: a popover, a menu, the map.
   *
   * Depth is a scarce signal. When every panel is raised, none of them is.
   */
  elevation?: "flat" | "resting" | "lifted";
} & HTMLAttributes<HTMLDivElement>) {
  const depth = {
    flat: "",
    resting: "shadow-resting",
    lifted: "shadow-lifted",
  }[elevation];

  return (
    <div
      {...rest}
      className={`border-border-base bg-surface-raised rounded-2xl border p-4 sm:p-5 ${depth} ${className}`}
    >
      {children}
    </div>
  );
}

/**
 * The page header.
 *
 * Three levels of emphasis, readable in three glances: an optional eyebrow
 * naming the section, the title, and one line of orientation. The title is
 * tracked tight because Geist at display sizes sets loose by default and looks
 * unset next to dense tabular data.
 */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  updatedAt,
  parent,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  /** Optional record timestamp, shown on detail pages as operational context. */
  updatedAt?: string | null;
  /**
   * The page this one sits under, on every screen that is not a destination in
   * the navigation itself.
   *
   * A LINK UPWARDS, deliberately, rather than a button that calls history
   * back. The two look identical and behave differently in exactly the moments
   * that matter here: a form that submitted and redirected leaves a stale form
   * one step back, and a finished tag flow leaves a scan that has already been
   * resolved. "Back" would return somebody to a page that no longer describes
   * the register; the parent always exists and always says what it is.
   *
   * The browser's own back is untouched and still works — this is the way up,
   * not a replacement for the way back.
   */
  parent?: { href: string; label: string };
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {parent ? (
          /*
            `-ml-2` so the chevron hangs in the margin and the label lines up
            with the title beneath it; the padding is there to make the target
            44px without the text appearing indented.
          */
          <Link
            href={parent.href}
            data-testid="page-parent"
            data-print="hide"
            className="text-text-muted hover:text-text mb-1 -ml-2 inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm transition-colors"
          >
            <ChevronLeftMark size={16} className="shrink-0" />
            {parent.label}
          </Link>
        ) : null}
        {eyebrow ? (
          <p className="text-text-subtle mb-1.5 text-[0.6875rem] font-semibold tracking-[0.14em] uppercase">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="text-[1.75rem] leading-[1.1] font-semibold tracking-tight text-balance sm:text-[2rem]">
          {title}
        </h1>
        {description ? (
          <p className="text-text-muted mt-1.5 max-w-[65ch] text-sm leading-relaxed">
            {description}
          </p>
        ) : null}
        {updatedAt ? (
          <p className="text-text-subtle mt-2 text-xs">
            Last updated <time dateTime={updatedAt}>{pilotDateOf(updatedAt) ?? updatedAt}</time>
          </p>
        ) : null}
      </div>
      {actions ? (
        <div data-print="hide" className="flex flex-wrap items-center gap-2">
          {actions}
        </div>
      ) : null}
    </header>
  );
}

type Tone = "neutral" | "success" | "warning" | "danger" | "info" | "primary";

const TONE_CLASSES: Record<Tone, string> = {
  neutral: "bg-surface-sunken text-text-muted border-border-base",
  success: "bg-success-soft text-success border-success/25",
  warning: "bg-warning-soft text-warning border-warning/25",
  danger: "bg-danger-soft text-danger border-danger/25",
  info: "bg-info-soft text-info border-info/25",
  primary: "bg-primary-soft text-primary border-primary/25",
};

/** The dot is drawn in the tone's own text colour, so it inherits contrast. */
const DOT_CLASSES: Record<Tone, string> = {
  neutral: "bg-text-subtle",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  primary: "bg-primary-solid",
};

/** Ring form of the same dot, for the second status axis. See Badge. */
const RING_CLASSES: Record<Tone, string> = {
  neutral: "border-text-subtle",
  success: "border-success",
  warning: "border-warning",
  danger: "border-danger",
  info: "border-info",
  primary: "border-primary",
};

/**
 * A status badge.
 *
 * The dot is decoration and is hidden from assistive technology: the label
 * beside it already carries the meaning, and announcing a bullet before every
 * status would be noise. Colour is never the only signal here — that is why
 * the label is not optional.
 *
 * `mark` distinguishes the two status AXES a pet carries.
 *
 * A record can show "Verified" beside "Up to date" — two green pills — or
 * "Pending" beside "Due soon", two amber ones. Same shape, same colour,
 * completely different subjects: one is what the office has decided about the
 * record, the other is where the animal stands against a vaccination
 * schedule. Read quickly in a list, they are indistinguishable, and the tone
 * makes it worse rather than better by giving both axes the same palette.
 *
 * A filled dot marks a decided state of the RECORD. A ring marks a standing
 * that decays with time, which is what a vaccination schedule does. The
 * mapping is meant to be learnable in one sitting, not guessed.
 */
export function Badge({
  tone = "neutral",
  mark = "dot",
  children,
  ...rest
}: { tone?: Tone; mark?: "dot" | "ring"; children: ReactNode } & HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      {...rest}
      className={`inline-flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-2 text-xs font-medium tracking-[-0.005em] ${TONE_CLASSES[tone]}`}
    >
      <span
        aria-hidden="true"
        className={
          mark === "ring"
            ? `size-1.5 rounded-full border-[1.5px] ${RING_CLASSES[tone]}`
            : `size-1.5 rounded-full ${DOT_CLASSES[tone]}`
        }
      />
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
    <>
      {/*
        Names the AXIS for anyone who cannot see the two badges sitting in
        different positions. "Verified" alone is ambiguous when the badge next
        to it says "Up to date" in the same colour; "Registration: Verified" is
        not. Hidden visually, because a sighted reader gets the same
        information from the filled-versus-ring mark and from position.

        OUTSIDE the badge, deliberately. Putting it inside changes the badge's
        own text content, and the suite locates these with
        `getByText("Active", { exact: true })` — four tests failed on exactly
        that. A sibling names the axis for a screen reader while leaving the
        badge's text the single word it has always been.
      */}
      <span className="sr-only">Registration: </span>
      <Badge tone={REGISTRATION_TONE[status]} mark="dot" data-registration-status={status}>
        {REGISTRATION_LABEL[status]}
      </Badge>
    </>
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
  return (
    <>
      {/*
        "Up to date" and "Due soon" say nothing about WHAT is up to date until
        you already know this screen. Naming the axis costs a screen-reader
        user two words and removes the guess.
      */}
      <span className="sr-only">Vaccination: </span>
      <Badge tone={STANDING_TONE[standing]} mark="ring" data-vaccination-standing={standing}>
        {STANDING_LABEL[standing]}
      </Badge>
    </>
  );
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
  return (
    <>
      {/*
        The third axis, and the one most easily confused with the first: a pet
        detail page shows "Verified" for the record and "Active" for its collar
        tag, both green. A filled mark, like registration, because a tag status
        is a decided fact rather than something that lapses with time.
      */}
      <span className="sr-only">Tag: </span>
      <Badge tone={TAG_TONE[status]} mark="dot" data-tag-status={status}>
        {TAG_LABEL[status]}
      </Badge>
    </>
  );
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
  // Transition is scoped to the properties that actually change, on a spring
  // curve. `transition-all` would animate layout properties too and is one of
  // the cheapest ways to make an interface feel sluggish on mid-range Android.
  const base =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium " +
    "transition-[background-color,box-shadow,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] " +
    "active:scale-[0.985]";
  const styles =
    variant === "primary"
      ? "bg-primary-solid text-primary-fg shadow-resting hover:bg-primary-solid-hover"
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
      <dt className="text-text-subtle text-[0.6875rem] font-semibold tracking-[0.12em] uppercase">
        {label}
      </dt>
      <dd className="mt-1 text-sm leading-snug tabular-nums">{children ?? "—"}</dd>
    </div>
  );
}

/**
 * The heading above a panel.
 *
 * Set as a micro-label rather than a small bold sentence, so it reads as
 * apparatus — the name of an instrument — instead of competing with the
 * content underneath. Matches the column labels in the overview strip, which
 * is the point: one voice for every label in the system.
 *
 * `id` is required because every section it heads is an `aria-labelledby`
 * target. A panel whose name is only visual is unnavigable by landmark.
 */
export function SectionLabel({
  id,
  children,
  as: As = "h2",
}: {
  id: string;
  children: ReactNode;
  as?: "h2" | "h3";
}) {
  return (
    <As
      id={id}
      className="text-text-subtle mb-2.5 text-[0.6875rem] font-semibold tracking-[0.12em] uppercase"
    >
      {children}
    </As>
  );
}
