"use client";

import { useEffect, useRef, useState } from "react";
import { searchPetsForTagging, type TaggablePet } from "@/app/actions/tags";
import { useActiveOptionInView, useDropPlacement } from "@/components/ui/drop-placement";
import { SUGGESTION_DELAY_MS } from "@identipet/domain";

/** Wait this long after the last keystroke before searching (shared with the phone). */
const SEARCH_DELAY_MS = SUGGESTION_DELAY_MS;

/**
 * Choose a registered pet for a tag: a list that drops down, and can be typed
 * into to narrow it.
 *
 * Only animals already in the register can be chosen — nothing here creates
 * one. The list comes from the `manage_tags`-guarded search, which shows no
 * archived records and at most ten at a time, and the link itself is refused
 * by the database for any pet that is missing, archived or already tagged,
 * whatever a client sends. A pet that already has a live tag is listed, so its
 * absence is not a mystery, but cannot be picked.
 *
 * A combobox in the ARIA sense: the input keeps focus, the arrow keys move
 * through the options, Enter chooses, Escape closes.
 *
 * It shows owner names, which is why it is only ever rendered for somebody who
 * manages tags.
 */
export function PetChooser({
  onChoose,
  idPrefix = "tag-assign",
}: {
  onChoose: (pet: TaggablePet) => void;
  idPrefix?: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [matches, setMatches] = useState<TaggablePet[] | null>(null);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const fieldRef = useRef<HTMLDivElement | null>(null);
  const latestRequest = useRef(0);

  // Search on opening and as the person types. The latest request wins.
  useEffect(() => {
    if (!open) return;
    const request = ++latestRequest.current;
    const timer = window.setTimeout(() => {
      void searchPetsForTagging(query).then((pets) => {
        if (request !== latestRequest.current) return;
        setMatches(pets);
        setActive(-1);
      });
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [open, query]);

  /*
    Where the list fits, and which way it opens — shared with every other
    dropdown in the application. See components/ui/drop-placement.ts for what
    the bottom bar does to a list that assumes it can drop 16rem downwards.
  */
  const drop = useDropPlacement(open, fieldRef, matches);
  useActiveOptionInView(
    open,
    active >= 0 && matches?.[active] ? `${idPrefix}-option-${matches[active].id}` : undefined,
  );

  function choose(pet: TaggablePet) {
    if (pet.hasLiveTag) return;
    setOpen(false);
    onChoose(pet);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    const count = matches?.length ?? 0;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActive((index) => Math.min(count - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter" && open && matches && active >= 0) {
      event.preventDefault();
      choose(matches[active]!);
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  }

  const activePet = open && active >= 0 ? matches?.[active] : undefined;
  const listId = `${idPrefix}-options`;
  const inputId = `${idPrefix}-search`;

  return (
    <div>
      <label htmlFor={inputId} className="block text-sm font-medium">
        Assign to a pet <span className="text-text-subtle font-normal">(optional)</span>
      </label>
      <p id={`${idPrefix}-search-hint`} className="text-text-muted mt-0.5 text-xs">
        Choose from the list, or type to find one. Only registered pets are listed. Leave this empty
        to keep the tag in storage.
      </p>

      <div ref={fieldRef} className="relative mt-2">
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activePet ? `tag-assign-option-${activePet.id}` : undefined}
          aria-describedby={`${idPrefix}-search-hint`}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          placeholder="Choose or type a pet's name"
          className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border pr-11 pl-3 text-sm"
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={open ? "Hide pets" : "Show pets"}
          // Keep focus in the input, so opening the list does not also close it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setOpen((value) => !value);
            inputRef.current?.focus();
          }}
          className="text-text-subtle hover:text-text absolute inset-y-0 right-0 flex w-11 items-center justify-center"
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
            aria-label="Registered pets"
            style={{ maxHeight: drop.maxHeight }}
            className={`border-border-base bg-surface-raised shadow-lifted absolute inset-x-0 z-30 overflow-y-auto overscroll-contain rounded-lg border py-1 ${
              drop.up ? "bottom-full mb-1" : "top-full mt-1"
            }`}
          >
            {matches === null ? (
              <li role="presentation" className="text-text-muted px-3 py-2 text-sm">
                Loading pets…
              </li>
            ) : null}
            {matches?.length === 0 ? (
              <li role="presentation" className="text-text-muted px-3 py-2 text-sm">
                No registered pet matches that. Register the animal first, or link the tag from its
                record later.
              </li>
            ) : null}
            {matches?.map((pet, index) => (
              <li
                key={pet.id}
                id={`${idPrefix}-option-${pet.id}`}
                role="option"
                aria-selected={index === active}
                aria-disabled={pet.hasLiveTag || undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(pet)}
                onMouseEnter={() => setActive(index)}
                /*
                  Two lines, not one wrapping row. The name, the note and the
                  owner all sat on one line with the note pushed right, so on a
                  phone "Already has a live tag" wrapped underneath and
                  right-aligned itself against nothing.
                */
                className={`flex min-h-11 flex-col justify-center gap-0.5 px-3 py-2 ${
                  index === active ? "bg-surface-sunken" : ""
                } ${pet.hasLiveTag ? "cursor-not-allowed" : "cursor-pointer"}`}
              >
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span
                    className={`text-sm font-medium ${pet.hasLiveTag ? "text-text-muted" : ""}`}
                  >
                    {pet.name}
                  </span>
                  {pet.hasLiveTag ? (
                    // A badge rather than dimming the whole row: the reason
                    // this pet cannot be picked is the thing to read, and
                    // fading it makes it the hardest thing on the row to read.
                    <span className="border-border-strong text-text-subtle rounded border px-1.5 py-0.5 text-[0.625rem] font-semibold tracking-[0.06em] uppercase">
                      Already has a live tag
                    </span>
                  ) : null}
                </span>
                <span className="text-text-subtle truncate text-xs">
                  {pet.species} · {pet.ownerName}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
