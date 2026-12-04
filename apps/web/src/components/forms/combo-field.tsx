"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_PAGE_SIZE,
  getPageItems,
  optionMatches,
  SUGGESTION_DELAY_MS,
  SUGGESTION_LIMIT,
} from "@identipet/domain";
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
 * ## No-JavaScript fallback
 *
 * The server renders a real `<select>`, and so does the first client render —
 * so the markup matches and there is no hydration mismatch to explain. The
 * combobox replaces it in an effect after mount. With no JavaScript the field
 * stays a real select. In async mode it contains the server-rendered recent
 * suggestions; searching the full register requires JavaScript.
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
  searchOptions,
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
  /** When provided, typed suggestions are fetched from the server after a short pause. */
  searchOptions?: (query: string) => Promise<{ value: string; label: string }[]>;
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
  const [chosenLabel, setChosenLabel] = useState(
    () => options.find((o) => o.value === (defaultValue ?? ""))?.label ?? "",
  );
  const [text, setText] = useState(chosenLabel);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [optionPage, setOptionPage] = useState(1);
  const [remoteMatches, setRemoteMatches] = useState<{ value: string; label: string }[] | null>(
    null,
  );
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const latestSearch = useRef(0);
  const box = useRef<HTMLDivElement | null>(null);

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
  const asyncMode = Boolean(searchOptions);
  const shown = asyncMode
    ? query.trim()
      ? (remoteMatches ?? [])
      : options
    : options.filter((o) => optionMatches(o.label, query));
  const optionPageCount = asyncMode ? 1 : Math.max(1, Math.ceil(shown.length / DEFAULT_PAGE_SIZE));
  const currentOptionPage = Math.min(optionPage, optionPageCount);
  const pageOptions = shown.slice(
    (currentOptionPage - 1) * DEFAULT_PAGE_SIZE,
    currentOptionPage * DEFAULT_PAGE_SIZE,
  );

  /*
    Placed after `shown` and before the non-enhanced branch's early return: it
    needs the filtered list, and a hook may not be called after a conditional
    return.
  */
  useActiveOptionInView(
    open,
    pageOptions[active] ? `${id}-opt-${pageOptions[active].value}` : undefined,
  );

  useEffect(() => {
    const trimmed = query.trim();
    if (!enhanced || !asyncMode || !open || !trimmed || !searchOptions) return;

    const request = ++latestSearch.current;
    const timer = window.setTimeout(() => {
      void searchOptions(trimmed).then(
        (matches) => {
          if (request !== latestSearch.current) return;
          setRemoteMatches(matches);
          setSearchLoading(false);
        },
        () => {
          if (request !== latestSearch.current) return;
          setRemoteMatches([]);
          setSearchFailed(true);
          setSearchLoading(false);
        },
      );
    }, SUGGESTION_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
      latestSearch.current += 1;
    };
  }, [asyncMode, enhanced, open, query, searchOptions]);

  const choose = useCallback((option: { value: string; label: string }) => {
    setChosen(option.value);
    setChosenLabel(option.label);
    setText(option.label);
    setOpen(false);
    setActive(0);
    setOptionPage(1);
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
        {searchOptions ? (
          <p className="text-text-subtle mt-1 text-xs">
            Enable JavaScript to search all owners; recent choices are shown here.
          </p>
        ) : null}
      </Wrapper>
    );
  }

  const listId = `${id}-listbox`;
  const activeOption = pageOptions[active];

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
            const value = event.target.value;
            setText(value);
            setOpen(true);
            setActive(0);
            setOptionPage(1);
            setRemoteMatches(null);
            setSearchFailed(false);
            setSearchLoading(Boolean(searchOptions && value.trim() && value !== chosenLabel));
            /*
              Emptying the box empties the choice. Leaving the old id behind
              would give a field that looks blank and still submits a
              household, which is the same lie as a stale fragment.
            */
            if (event.target.value.trim() === "") setChosen("");
            if (event.target.value.trim() === "") setChosenLabel("");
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
              setActive((i) => {
                const next = i + step;
                if (next < 0 && currentOptionPage > 1) {
                  setOptionPage(currentOptionPage - 1);
                  return Math.min(
                    DEFAULT_PAGE_SIZE - 1,
                    shown.length - (currentOptionPage - 1) * DEFAULT_PAGE_SIZE - 1,
                  );
                }
                if (next >= pageOptions.length && currentOptionPage < optionPageCount) {
                  setOptionPage(currentOptionPage + 1);
                  return 0;
                }
                return Math.min(Math.max(next, 0), Math.max(pageOptions.length - 1, 0));
              });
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
          <div
            className={`border-border-strong bg-surface-raised absolute z-30 w-full rounded-lg border shadow-lg ${
              drop.up ? "bottom-full mb-1" : "top-full mt-1"
            }`}
          >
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
              style={{ maxHeight: drop.maxHeight - (optionPageCount > 1 ? 48 : 0) }}
              className="overflow-auto overscroll-contain"
            >
              {asyncMode && query.trim() && searchLoading ? (
                <li className="text-text-muted px-3 py-2 text-sm">Searching…</li>
              ) : asyncMode && query.trim() && searchFailed ? (
                <li className="text-text-muted px-3 py-2 text-sm">
                  Could not load matches. Try again.
                </li>
              ) : shown.length === 0 ? (
                <li className="text-text-muted px-3 py-2 text-sm">
                  {asyncMode
                    ? "No matches. Clear the box to see recent owners."
                    : "No matches. Clear the box to see the whole list."}
                </li>
              ) : (
                pageOptions.map((option, index) => (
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
            {optionPageCount > 1 ? (
              <nav
                aria-label={`${label} options pages`}
                className="border-border-base flex flex-wrap items-center justify-center gap-1 border-t p-1"
              >
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={currentOptionPage <= 1}
                  className="min-h-11 min-w-11 rounded-md border px-2"
                  onClick={() => {
                    setOptionPage(currentOptionPage - 1);
                    setActive(0);
                  }}
                >
                  ‹
                </button>
                {getPageItems(currentOptionPage, optionPageCount).map((item, index) =>
                  item === "ellipsis" ? (
                    <span key={`ellipsis-${index}`} aria-hidden="true" className="px-1">
                      …
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      aria-label={`Page ${item}`}
                      aria-current={item === currentOptionPage ? "page" : undefined}
                      className="min-h-11 min-w-11 rounded-md border px-2"
                      onClick={() => {
                        setOptionPage(item);
                        setActive(0);
                      }}
                    >
                      {item}
                    </button>
                  ),
                )}
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={currentOptionPage >= optionPageCount}
                  className="min-h-11 min-w-11 rounded-md border px-2"
                  onClick={() => {
                    setOptionPage(currentOptionPage + 1);
                    setActive(0);
                  }}
                >
                  ›
                </button>
              </nav>
            ) : null}
          </div>
        ) : null}
      </div>

      {/*
        Said out loud, because a list changing under a text box is invisible to
        anybody not watching it — including a screen-reader user, for whom the
        options have simply gone.
      */}
      <p role="status" className="text-text-subtle mt-1 text-xs">
        {asyncMode
          ? query.trim()
            ? searchLoading
              ? "Searching all owners…"
              : searchFailed
                ? "Search failed"
                : shown.length === SUGGESTION_LIMIT
                  ? `First ${SUGGESTION_LIMIT} matches`
                  : `${shown.length} owner suggestions`
            : `Showing up to ${SUGGESTION_LIMIT} most recent owners. Type to search all owners.`
          : query === ""
            ? `${options.length} to choose from; showing ${pageOptions.length} on page ${currentOptionPage} of ${optionPageCount}`
            : shown.length === 0
              ? "No matches"
              : `${shown.length} of ${options.length} match`}
      </p>
    </Wrapper>
  );
}
