"use client";

import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";

/**
 * Accessible form primitives.
 *
 * Two rules every field here follows, because they are the ones most often
 * broken and most costly to a keyboard or screen-reader user:
 *
 *   1. The error message is wired to the input with aria-describedby, and the
 *      input carries aria-invalid. A red border alone communicates nothing to
 *      someone who cannot see it.
 *   2. "Required" is conveyed in the accessible name, not only by an asterisk.
 */

export const CONTROL =
  "border-border-strong bg-surface-raised text-text min-h-11 w-full rounded-lg border px-3 text-sm";

export function Wrapper({
  id,
  label,
  required,
  hint,
  errors,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  errors?: string[];
  children: ReactNode;
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = errors?.length ? `${id}-error` : undefined;

  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
        {required ? (
          <span className="text-danger ml-0.5" aria-hidden="true">
            *
          </span>
        ) : (
          // The space is a real character: margin alone is invisible to the accessible name ("Breed(optional)").
          <span className="text-text-subtle text-xs font-normal"> (optional)</span>
        )}
      </label>

      {children}

      {/*
        The hint goes BELOW the control, not between the label and it.

        Above, it pushed the input down by a line wherever a field had one, so
        in any row of fields — Contact number beside Email, Breed beside Sex and
        Colour — the boxes stopped lining up with their neighbours. Label on
        top, control directly under it, then the supporting text: every control
        in a row now starts at the same height whatever its hint says. It stays
        wired through aria-describedby, so a screen reader still hears it with
        the field.
      */}
      {hint ? (
        <p id={hintId} className="text-text-subtle mt-1 text-xs">
          {hint}
        </p>
      ) : null}

      {errors?.length ? (
        <p id={errorId} className="text-danger mt-1 text-xs">
          {errors.join(" ")}
        </p>
      ) : null}
    </div>
  );
}

export function describedBy(id: string, hint?: string, errors?: string[]) {
  return (
    [hint ? `${id}-hint` : null, errors?.length ? `${id}-error` : null].filter(Boolean).join(" ") ||
    undefined
  );
}

export function TextField({
  id,
  name,
  label,
  defaultValue,
  value,
  onChange,
  required,
  hint,
  errors,
  type = "text",
  placeholder,
  autoComplete,
}: {
  id: string;
  name: string;
  label: string;
  /** Uncontrolled default. Mutually exclusive with `value`. */
  defaultValue?: string | null;
  /** Controlled value. Requires `onChange`, or the field is read-only in React. */
  value?: string;
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  required?: boolean;
  hint?: string;
  errors?: string[];
  type?: string;
  placeholder?: string;
  autoComplete?: string;
}) {
  // React warns — and the field silently stops accepting input — if both are
  // passed, so pick one rather than spreading both onto the element.
  const binding = value === undefined ? { defaultValue: defaultValue ?? "" } : { value, onChange };
  return (
    <Wrapper id={id} label={label} required={required} hint={hint} errors={errors}>
      <input
        id={id}
        name={name}
        type={type}
        {...binding}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required={required}
        aria-required={required || undefined}
        aria-invalid={errors?.length ? true : undefined}
        aria-describedby={describedBy(id, hint, errors)}
        className={CONTROL}
      />
    </Wrapper>
  );
}

/**
 * A password field with an explicit reveal control.
 *
 * Password managers continue to see the original `name` and `autocomplete`
 * values; changing the rendered type only lets the person check what they
 * typed before submitting a one-time or newly chosen password.
 */
export function PasswordField({
  id,
  name,
  label,
  required,
  hint,
  errors,
  autoComplete,
}: {
  id: string;
  name: string;
  label: string;
  required?: boolean;
  hint?: string;
  errors?: string[];
  autoComplete?: string;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <Wrapper id={id} label={label} required={required} hint={hint} errors={errors}>
      <div className="relative">
        <input
          id={id}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          required={required}
          aria-required={required || undefined}
          aria-invalid={errors?.length ? true : undefined}
          aria-describedby={describedBy(id, hint, errors)}
          className={`${CONTROL} pr-16`}
        />
        <button
          type="button"
          aria-controls={id}
          aria-pressed={visible}
          aria-label={`${visible ? "Hide" : "Show"} password`}
          onClick={() => setVisible((current) => !current)}
          className="text-primary hover:text-primary-hover absolute inset-y-0 right-0 min-w-14 px-3 text-xs font-medium"
        >
          {visible ? "Hide" : "Show"}
        </button>
      </div>
    </Wrapper>
  );
}

export function TextAreaField({
  id,
  name,
  label,
  defaultValue,
  hint,
  errors,
  rows = 3,
}: {
  id: string;
  name: string;
  label: string;
  defaultValue?: string | null;
  hint?: string;
  errors?: string[];
  rows?: number;
}) {
  return (
    <Wrapper id={id} label={label} hint={hint} errors={errors}>
      <textarea
        id={id}
        name={name}
        rows={rows}
        defaultValue={defaultValue ?? ""}
        aria-invalid={errors?.length ? true : undefined}
        aria-describedby={describedBy(id, hint, errors)}
        className={`${CONTROL} py-2`}
      />
    </Wrapper>
  );
}

export function SelectField({
  id,
  name,
  label,
  defaultValue,
  options,
  required,
  hint,
  errors,
  placeholder,
}: {
  id: string;
  name: string;
  label: string;
  defaultValue?: string | null;
  options: { value: string; label: string }[];
  required?: boolean;
  hint?: string;
  errors?: string[];
  placeholder?: string;
}) {
  return (
    <Wrapper id={id} label={label} required={required} hint={hint} errors={errors}>
      <select
        id={id}
        name={name}
        defaultValue={defaultValue ?? ""}
        required={required}
        aria-required={required || undefined}
        aria-invalid={errors?.length ? true : undefined}
        aria-describedby={describedBy(id, hint, errors)}
        className={CONTROL}
      >
        {placeholder ? <option value="">{placeholder}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Wrapper>
  );
}

/**
 * Top-of-form summary, which takes focus when a submit fails.
 *
 * It carried `tabIndex={-1}` and a comment saying it was "focusable so it can
 * be announced after a failed submit". Nothing ever focused it — there was not
 * a single `.focus()` call in the application — so the attribute was doing
 * nothing except making the intent look implemented.
 *
 * The cost is concrete on the registration forms, which are long. A staff
 * member tabs to Save at the bottom, the server rejects the record, and the
 * explanation renders at the top of a form they now have to shift-tab back
 * through to find. `role="alert"` does get the text announced, but announcing
 * is not the same as arriving: reading position and focus both stay on the
 * button.
 *
 * Focus moves on ERROR only. Pulling focus on success interrupts someone who
 * is already moving on, and a success message has nothing to act on.
 */
export function FormMessage({
  status,
  message,
}: {
  status: "idle" | "success" | "error";
  message?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  /*
    The DEPENDENCY ARRAY is the guard here, and it is doing real work.

    Focus must move when the form enters an error and not on every render
    afterwards. A version that focuses on each render drags focus back to the
    summary while the person is typing their correction — the field they
    navigated to becomes unreachable, and an accessibility fix becomes a
    keyboard trap. Listing `status` and `message` means the effect re-runs only
    when the summary is actually saying something new.

    An earlier version also tracked the previously-shown message in a ref. That
    was redundant: mutation testing showed removing the extra check changed no
    behaviour, because the deps array had already prevented the re-run. Deleted
    rather than kept as belt-and-braces — a guard that cannot fail is a guard
    that misleads the next reader about where the safety comes from.
  */
  useEffect(() => {
    if (status === "error" && message) ref.current?.focus();
  }, [status, message]);

  if (status === "idle" || !message) return null;

  const tone =
    status === "error"
      ? "border-danger/40 bg-danger-soft text-danger"
      : "border-success/40 bg-success-soft text-success";

  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      data-form-message={status}
      className={`rounded-lg border p-3 text-sm ${tone}`}
    >
      {message}
    </div>
  );
}
