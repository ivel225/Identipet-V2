"use client";

import { useState, useTransition } from "react";
import { searchPetsForTagging, type TaggablePet } from "@/app/actions/tags";

/**
 * Find a registered pet to put a tag on.
 *
 * Only animals already in the register can be chosen — nothing here creates
 * one. The search is the `manage_tags`-guarded action, which lists no archived
 * records, and the link itself is refused by the database for any pet that is
 * missing or archived, whatever a client sends.
 *
 * It returns owner names, which is why it is only ever rendered for somebody
 * who manages tags.
 */
export function PetChooser({ onChoose }: { onChoose: (pet: TaggablePet) => void }) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<TaggablePet[] | null>(null);
  const [pending, startTransition] = useTransition();

  function search() {
    const q = query.trim();
    if (q.length < 2) return;
    startTransition(async () => {
      setMatches(await searchPetsForTagging(q));
    });
  }

  return (
    <div>
      <label htmlFor="tag-assign-search" className="block text-sm font-medium">
        Assign to a pet <span className="text-text-subtle font-normal">(optional)</span>
      </label>
      <p id="tag-assign-search-hint" className="text-text-muted mt-0.5 text-xs">
        Only registered pets are listed. Leave this empty to keep the tag in storage.
      </p>

      <div className="mt-2 flex flex-wrap gap-2">
        <input
          id="tag-assign-search"
          type="search"
          value={query}
          aria-describedby="tag-assign-search-hint"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              search();
            }
          }}
          placeholder="Pet name, breed or markings"
          className="border-border-strong bg-surface-raised min-h-11 min-w-0 flex-1 rounded-lg border px-3 text-sm"
        />
        <button
          type="button"
          onClick={search}
          disabled={pending || query.trim().length < 2}
          className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Searching…" : "Search"}
        </button>
      </div>

      {matches?.length === 0 ? (
        <p className="text-text-muted mt-2 text-sm">
          No registered pet matches that. Register the animal first, or link the tag from its record
          later.
        </p>
      ) : null}

      {matches && matches.length > 0 ? (
        <ul className="divide-border-base border-border-base mt-2 divide-y rounded-lg border">
          {matches.map((pet) => (
            <li key={pet.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <span className="min-w-0">
                <span className="text-sm font-medium">{pet.name}</span>
                <span className="text-text-subtle ml-2 text-xs">
                  {pet.species} · {pet.ownerName}
                </span>
              </span>

              {/*
                A pet may hold one live tag. Said here, before the tag is
                written, rather than as a refusal after it has been read back.
              */}
              {pet.hasLiveTag ? (
                <span className="text-text-subtle ml-auto text-xs">Already has a live tag</span>
              ) : (
                <button
                  type="button"
                  onClick={() => onChoose(pet)}
                  aria-label={`Choose ${pet.name}`}
                  className="text-primary ml-auto min-h-11 text-sm font-medium hover:underline"
                >
                  Choose
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
