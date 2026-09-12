"use client";

import { useId, useRef, useState } from "react";
import { useActiveOptionInView, useDropPlacement } from "@/components/ui/drop-placement";
import { TAG_LABEL_MAX } from "@identipet/domain";

/**
 * Choosing a tag that is already in storage, or typing the ID printed on one.
 *
 * This was a `<datalist>`, which is the right idea and the wrong control on the
 * device this is used from. Chrome for Android gives a datalist no affordance
 * at all — no chevron, nothing to press — so a clerk standing over a box of
 * confirmed tags saw a plain text field and had to read an ID off a chip and
 * type it. The suggestions were there the whole time and there was no way to
 * discover them. Reported from a physical phone, which is the only place it
 * shows.
 *
 * So: a real combobox, with a button that says it opens. Typing is still
 * allowed and still free — a tag whose ID is printed on the chip but which
 * nothing has scanned into storage is a legitimate thing to link, and the
 * server refuses the ones that are not.
 *
 * The list is short by nature: tags ready in storage, which is a drawer's
 * worth rather than a register's. No search, therefore — typing filters what
 * is shown, and that is enough at this size.
 *
 * It opens from the chevron or the down arrow, and NOT from focus or typing.
 * Opening on focus is the friendlier default and it fought everything around
 * it here: the field sits above a button in one place and above a reason box
 * in another, and a list that appears the moment somebody touches the field
 * stands between them and whatever they meant to do next. The chevron is the
 * affordance that was missing; it does not have to be automatic as well.
 */
export function TagIdCombo({
  id,
  label,
  value,
  onChange,
  options,
  hint,
  disabled,
  action,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  /** Tag IDs ready in storage. May be empty — typing still works. */
  options: readonly string[];
  hint?: React.ReactNode;
  disabled?: boolean;
  /**
   * The control that acts on the chosen ID, rendered INSIDE this component.
   *
   * Not a nicety. The list is in the page's flow, so anything below it moves
   * when it opens — and focus leaving this control is what closes it. With the
   * button outside, pressing it closed the list, the button jumped up into the
   * gap, and the release landed on nothing: a button that could not be pressed
   * while the list was open. Inside, focusing it changes nothing and the
   * button stays where it was aimed at.
   */
  action?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const fieldRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listId = useId();

  const query = value.trim().toUpperCase();
  const shown = query === "" ? options : options.filter((o) => o.toUpperCase().includes(query));

  // Only the height matters now the list is in flow; see the note below.
  const drop = useDropPlacement(open, fieldRef, shown.length);
  useActiveOptionInView(open, shown[active] ? `${listId}-${shown[active]}` : undefined);

  /*
    Closes when focus leaves the control — NOT on a pointer press outside it,
    which is how the other dropdowns here do it.

    The difference matters because this list sits in the page's flow rather
    than floating over it. Closing on pointerdown meant the list collapsed
    between the press and the release, the button beneath it jumped up into the
    gap, and the release landed somewhere else: the press did nothing at all.
    Playwright caught it as a click that never took; a person would have caught
    it as a button that ignores them.

    Focus-out fires after the click has been delivered, so the button is still
    where it was when it was pressed.
  */
  function onFocusOut(event: React.FocusEvent<HTMLDivElement>) {
    if (!fieldRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
  }

  function choose(next: string) {
    onChange(next);
    setOpen(false);
    setActive(-1);
    inputRef.current?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(shown.length - 1, i + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (event.key === "Enter" && open && shown[active]) {
      // Only while the list is open with something highlighted: this field
      // sits beside a button, and swallowing Enter otherwise would break it.
      event.preventDefault();
      choose(shown[active]);
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>

      <div ref={fieldRef} onBlur={onFocusOut} className="relative mt-1 sm:max-w-xs">
        {/* Its own positioned box, so the chevron centres on the FIELD rather
            than on the control as a whole. */}
        <div className="relative">
          <input
            ref={inputRef}
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && shown[active] ? `${listId}-${shown[active]}` : undefined}
            value={value}
            disabled={disabled}
            onChange={(event) => {
              onChange(event.target.value);
              setActive(-1);
            }}
            onKeyDown={onKeyDown}
            placeholder="Choose or type an ID"
            maxLength={TAG_LABEL_MAX}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border pr-11 pl-3 font-mono text-sm uppercase"
          />

          {/*
          The affordance the datalist never had. `tabIndex={-1}` and a
          prevented mousedown keep focus in the field, so opening the list does
          not immediately close it again.
        */}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            aria-label={open ? "Hide tags in storage" : "Show tags in storage"}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setOpen((value) => !value);
              inputRef.current?.focus();
            }}
            /*
            Pinned to the INPUT's height, not to the box. The list is
            absolutely positioned inside this same box so it can hang under
            the field, and `inset-y-0` therefore stretched the chevron down
            the side of the open list — it floated beside the second row.
          */
            className="text-text-subtle hover:text-text absolute top-0 right-0 flex h-11 w-11 items-center justify-center"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4" fill="none">
              <path
                d="m6 9 6 6 6-6"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>

          {open ? (
            <ul
              id={listId}
              role="listbox"
              aria-label="Tags in storage"
              /*
            Under the field and IN the page's flow, which is the arrangement
            that survived a phone.

            Floating over the page put the list across the card below it, and
            anchoring it beneath the whole control left it hanging under the
            button, detached from the field it belongs to — it read as a
            panel belonging to nothing. In flow it sits where a list should,
            and pushes the button down rather than covering it.

            A list in flow is only safe because closing is not tied to
            pointers or focus: it closes on the chevron, on Escape, and on
            choosing. Anything that collapsed it mid-press moved the button
            out from under the release — see the note on `onFocusOut`.
          */
              /*
              Floats under the field, like the pet chooser on the scan screen:
              the same lifted surface, the same measured height, the same flip
              upwards when the foot of the screen is nearer than the top. One
              kind of dropdown in one application.

              Floating is also what makes closing on focus-out safe. An earlier
              version put the list in the page's flow, where closing it moved
              everything below back up — including the button being pressed,
              out from under the release. Nothing moves now.
            */
              style={{ maxHeight: drop.maxHeight }}
              className={`border-border-base bg-surface-raised shadow-lifted absolute inset-x-0 z-30 overflow-y-auto overscroll-contain rounded-lg border py-1 ${
                drop.up ? "bottom-full mb-1" : "top-full mt-1"
              }`}
            >
              {shown.length === 0 ? (
                <li role="presentation" className="text-text-muted px-3 py-2 text-sm">
                  {options.length === 0
                    ? "No tags are ready in storage. Scan a blank tag first, or type the ID printed on a confirmed one."
                    : "No tag in storage matches that. Type the full ID to use a tag anyway."}
                </li>
              ) : (
                shown.map((option, index) => (
                  <li
                    key={option}
                    id={`${listId}-${option}`}
                    role="option"
                    aria-selected={option === value.trim().toUpperCase()}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(option)}
                    onMouseEnter={() => setActive(index)}
                    className={`flex min-h-11 cursor-pointer items-center px-3 font-mono text-sm ${
                      index === active ? "bg-surface-sunken" : ""
                    }`}
                  >
                    {option}
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </div>

        {action ? <div className="mt-2">{action}</div> : null}
      </div>

      {hint ? <p className="text-text-subtle mt-1 text-xs">{hint}</p> : null}
    </div>
  );
}
