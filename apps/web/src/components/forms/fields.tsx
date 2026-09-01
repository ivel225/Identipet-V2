import type { ChangeEvent, ReactNode } from "react";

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

const CONTROL =
  "border-border-strong bg-surface-raised text-text min-h-11 w-full rounded-lg border px-3 text-sm";

function Wrapper({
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
          <span className="text-text-subtle ml-1 text-xs font-normal">(optional)</span>
        )}
      </label>

      {hint ? (
        <p id={hintId} className="text-text-subtle mb-1 text-xs">
          {hint}
        </p>
      ) : null}

      {children}

      {errors?.length ? (
        <p id={errorId} className="text-danger mt-1 text-xs">
          {errors.join(" ")}
        </p>
      ) : null}
    </div>
  );
}

function describedBy(id: string, hint?: string, errors?: string[]) {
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

/** Top-of-form summary. Focusable so it can be announced after a failed submit. */
export function FormMessage({
  status,
  message,
}: {
  status: "idle" | "success" | "error";
  message?: string;
}) {
  if (status === "idle" || !message) return null;

  const tone =
    status === "error"
      ? "border-danger/40 bg-danger-soft text-danger"
      : "border-success/40 bg-success-soft text-success";

  return (
    <div role="alert" tabIndex={-1} className={`rounded-lg border p-3 text-sm ${tone}`}>
      {message}
    </div>
  );
}
