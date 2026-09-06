"use client";

import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { optionMatches } from "@identipet/domain";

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
  filterLabel,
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
  /**
   * Turns on a box for narrowing a long list, labelled with this text.
   *
   * Opt-in per field rather than automatic on length: a filter above a
   * four-option list is clutter that costs a tab stop.
   *
   * The label deliberately does NOT repeat the field's own name. "Find a
   * barangay" beside a field labelled "Barangay" gives two controls whose
   * accessible names share a word, and `getByLabel("Owner")` then matches both
   * the select and its filter — which broke three existing tests the moment
   * this was added. Making those selectors exact is not the fix either, since
   * the label text carries "(optional)" or a required marker. So the filter is
   * named for what you do to it, and the field above it says what it is.
   */
  filterLabel?: string;
}) {
  const [query, setQuery] = useState("");

  /*
    What is currently chosen, tracked rather than assumed.

    This filtered against `defaultValue` at first, which is the value the field
    STARTED with — so the protection below did nothing the moment somebody
    picked something. Choose Carmen, type "lapasan" to check another barangay
    exists, and Carmen was filtered out from under the selection. The test for
    it failed, which is the only reason this is right now.

    Tracked in state rather than by making the select controlled, so
    `defaultValue` keeps meaning what it means everywhere else in this file and
    an uncontrolled form stays uncontrolled.
  */
  const [chosen, setChosen] = useState(defaultValue ?? "");

  /*
    The list the select actually shows.

    The CHOSEN option is always kept, whatever has been typed. A `<select>`
    whose selected `<option>` is removed does not go blank — it falls to
    whichever option is now first. So narrowing the list to look something up
    would silently change the answer already recorded in the form, and the
    person doing the looking would have no reason to check. That is the whole
    hazard of filtering a real form control instead of a listbox.
  */
  const shown = filterLabel
    ? options.filter((o) => o.value === chosen || optionMatches(o.label, query))
    : options;

  return (
    <Wrapper id={id} label={label} required={required} hint={hint} errors={errors}>
      {filterLabel ? (
        <div className="mb-2">
          <label htmlFor={`${id}-filter`} className="text-text-subtle mb-1 block text-xs">
            {filterLabel}
          </label>
          <input
            id={`${id}-filter`}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            /*
              Not `name`d, so it is never submitted. This narrows what is on
              screen and decides nothing; the select below is still the field.
            */
            autoComplete="off"
            placeholder="Type any part of the name"
            className={`${CONTROL} py-2`}
          />
          {/*
            The count, announced politely.

            Typing into a box and having a list change underneath is invisible
            to anybody not watching the list — including a screen-reader user,
            for whom the options are simply gone. "No matches" also stops the
            reading that the register is empty.
          */}
          <p role="status" className="text-text-subtle mt-1 text-xs">
            {query.trim() === ""
              ? `${options.length} to choose from`
              : shown.length === 0
                ? "No matches. Clear the box to see the whole list."
                : `${shown.length} of ${options.length} match`}
          </p>
        </div>
      ) : null}

      <select
        id={id}
        name={name}
        defaultValue={defaultValue ?? ""}
        onChange={filterLabel ? (e) => setChosen(e.target.value) : undefined}
        required={required}
        aria-required={required || undefined}
        aria-invalid={errors?.length ? true : undefined}
        aria-describedby={describedBy(id, hint, errors)}
        className={CONTROL}
      >
        {placeholder ? <option value="">{placeholder}</option> : null}
        {shown.map((o) => (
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
