"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { optionMatches } from "@identipet/domain";
import { useActiveOptionInView, useDropPlacement } from "@/components/ui/drop-placement";
import { CONTROL, describedBy, Wrapper } from "./fields";

/**
 * A dropdown you can type into.
 *
 * ## Why this is not a `<select>`
 *
 * A `<select>` does jump as you type — and it matches from the START of the
 * label. Every barangay in this register is named "Barangay Carmen", "Barangay
 * Camaman-an", "Barangay Lapasan": all eighty share the first nine characters,
 * so typing "carmen" moves nothing and you have to get as far as "Barangay
 * Carm" before the list responds, by which point scrolling was faster. The
 * feature exists and the data defeats it. The owner list has the opposite
 * problem and the same answer — it is as long as the register and sorted by
 * full name, so somebody looking for "Reyes" should not need to know it is
 * filed under "Ana".
 *
 * A first attempt put a separate filter box above the select. It worked and it
 * was the wrong shape: two controls and two tab stops for one decision, and the
 * field you typed into was not the field holding the answer. This is one
 * control.
 *
 * ## It still works with JavaScript off
 *
 * The server renders a real `<select>`, and so does the first client render —
 * so the markup matches and there is no hydration mismatch to explain. The
 * combobox replaces it in an effect after mount. With no JavaScript the field
 * stays the plain list it always was, which matters because these forms post
 * through a Server Action that Next can submit without JS.
 *
 * Only one of the two is ever in the tree, so only one control carries `name`
 * and only one value can be submitted.
 *
 * ## What is submitted is an id, never what was typed
 *
 * A hidden input carries the chosen id; the text box is for finding and
 * decides nothing. That is load-bearing rather than tidy: owner labels are NOT
 * unique — the fixtures alone hold two households called Carmela Aquino — so
 * resolving a typed name back to a record would be a guess between real people.
 */
export function ComboField({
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
  /*
    Whether this has hydrated, asked the way React means it to be asked.

    `useSyncExternalStore` returns the server snapshot during SSR and the first
    client render, then the client snapshot — which is exactly "has hydration
    finished", with no effect and no cascading render. The `useEffect`
    + `setState` version of this is what the lint rule objects to, and it is
    right to: it re-renders every field on every mount for a value that never
    changes afterwards.
  */
  const enhanced = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const [chosen, setChosen] = useState(defaultValue ?? "");
  const [text, setText] = useState(
    () => options.find((o) => o.value === (defaultValue ?? ""))?.label ?? "",
  );
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement | null>(null);

  const chosenLabel = options.find((o) => o.value === chosen)?.label ?? "";

  /*
    Where this list fits, and which way it opens.

    Eighty barangays dropping downwards from a field near the foot of a long
    form was the worst instance of the bug this measures away: the bottom bar
    is fixed over the viewport, so the last two thirds of the list were behind
    it. See components/ui/drop-placement.ts.
  */
  const drop = useDropPlacement(open, box, options.length);

  /*
    Typing filters; a name already chosen does not.

    Once something is picked the box holds its full label, and treating that as
    a query would narrow the list to the single option already selected — so
    reopening it to change your mind would show you nothing but the thing you
    were trying to change.
  */
  const query = text === chosenLabel ? "" : text;
  const shown = options.filter((o) => optionMatches(o.label, query));

  /*
    Placed after `shown` and before the non-enhanced branch's early return: it
    needs the filtered list, and a hook may not be called after a conditional
    return.
  */
  useActiveOptionInView(open, shown[active] ? `${id}-opt-${shown[active].value}` : undefined);

  const choose = useCallback((option: { value: string; label: string }) => {
    setChosen(option.value);
    setText(option.label);
    setOpen(false);
    setActive(0);
  }, []);

  /*
    Clicking away puts back the name of whatever is actually chosen.

    Otherwise the box keeps a half-typed fragment — "carm" — sitting above a
    hidden input holding a different household entirely, and the form reads as
    though the fragment were the answer. What is on screen and what will be
    submitted have to agree, particularly when only one of them is submitted.
  */
  useEffect(() => {
    if (!enhanced) return;
    function onPointerDown(event: PointerEvent) {
      if (box.current?.contains(event.target as Node)) return;
      setOpen(false);
      setText(chosenLabel);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [enhanced, chosenLabel]);

  if (!enhanced) {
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

  const listId = `${id}-listbox`;
  const activeOption = shown[active];

  return (
    <Wrapper id={id} label={label} required={required} hint={hint} errors={errors}>
      <input type="hidden" name={name} value={chosen} />

      <div ref={box} className="relative">
        <input
          id={id}
          type="text"
          role="combobox"
          value={text}
          placeholder={placeholder}
          autoComplete="off"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            open && activeOption ? `${id}-opt-${activeOption.value}` : undefined
          }
          aria-required={required || undefined}
          aria-invalid={errors?.length ? true : undefined}
          aria-describedby={describedBy(id, hint, errors)}
          className={CONTROL}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(true);
            setActive(0);
            /*
              Emptying the box empties the choice. Leaving the old id behind
              would give a field that looks blank and still submits a
              household, which is the same lie as a stale fragment.
            */
            if (event.target.value.trim() === "") setChosen("");
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (!open) {
                setOpen(true);
                return;
              }
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((i) => Math.min(Math.max(i + step, 0), Math.max(shown.length - 1, 0)));
              return;
            }

            if (event.key === "Enter") {
              /*
                Swallowed only when the list is open with something to commit.
                A combobox that eats Enter unconditionally is a form nobody can
                submit from the keyboard.
              */
              if (open && activeOption) {
                event.preventDefault();
                choose(activeOption);
              }
              return;
            }

            if (event.key === "Escape") {
              event.preventDefault();
              setOpen(false);
              setText(chosenLabel);
            }
          }}
        />

        {open ? (
          <ul
            id={listId}
            role="listbox"
            /*
              Deliberately unnamed. `aria-label={label}` reads well in isolation
              and makes `getByLabel("Barangay")` match the listbox as well as
              the combobox — the same collision the separate filter box caused,
              moved somewhere harder to spot. The combobox is named, points here
              with `aria-controls`, and is what the reader is in; the list needs
              no second name of its own.
            */
            style={{ maxHeight: drop.maxHeight }}
            className={`border-border-strong bg-surface-raised absolute z-30 w-full overflow-auto overscroll-contain rounded-lg border shadow-lg ${
              drop.up ? "bottom-full mb-1" : "top-full mt-1"
            }`}
          >
            {shown.length === 0 ? (
              <li className="text-text-muted px-3 py-2 text-sm">
                No matches. Clear the box to see the whole list.
              </li>
            ) : (
              shown.map((option, index) => (
                <li
                  key={option.value}
                  id={`${id}-opt-${option.value}`}
                  role="option"
                  aria-selected={option.value === chosen}
                  /*
                    `pointerdown`, not `click`. A click lands after blur, and
                    the outside-pointer handler above has by then closed the
                    list and restored the chosen name — so the option is gone
                    before the click reaches it.
                  */
                  onPointerDown={(event) => {
                    event.preventDefault();
                    choose(option);
                  }}
                  onMouseEnter={() => setActive(index)}
                  /*
                    44px. This replaced a native picker, so it is now the only
                    way to choose one of eighty things on a phone held in one
                    hand at somebody's gate.
                  */
                  className={`min-h-11 cursor-pointer px-3 py-2.5 text-sm ${
                    index === active ? "bg-surface-sunken" : ""
                  } ${option.value === chosen ? "font-medium" : ""}`}
                >
                  {option.label}
                </li>
              ))
            )}
          </ul>
        ) : null}
      </div>

      {/*
        Said out loud, because a list changing under a text box is invisible to
        anybody not watching it — including a screen-reader user, for whom the
        options have simply gone.
      */}
      <p role="status" className="text-text-subtle mt-1 text-xs">
        {query === ""
          ? `${options.length} to choose from`
          : shown.length === 0
            ? "No matches"
            : `${shown.length} of ${options.length} match`}
      </p>
    </Wrapper>
  );
}
