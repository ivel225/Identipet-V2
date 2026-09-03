"use client";

import { useState, useTransition } from "react";
import { issueTag, searchPetsForTagging, type TaggablePet } from "@/app/actions/tags";
import { Card } from "@/components/ui/primitives";
import { TagWriter } from "@/components/tags/tag-writer";

/**
 * Assign a blank tag to a pet, from the scan screen.
 *
 * The office buys empty NTAG215s, so the common act is not "identify this
 * animal" but "make this tag belong to that animal". Provisioning already
 * existed on the pet's own record, which is the right place when the record is
 * already open — and the wrong place when somebody is standing at a desk with
 * a bag of blank tags and a queue of animals, because it means finding the pet
 * first and only then discovering which tag they picked up.
 *
 * This is the other direction: the tag is in your hand, so start there.
 *
 * ## Why it is behind `manage_tags`
 *
 * The scan screen is open to field personnel, who do not hold that capability.
 * The search below returns owner names, so an unguarded version would turn the
 * one screen designed around holding an animal's collar into a way to browse
 * households. The server action refuses independently — this only decides
 * whether the control is offered.
 */

type Stage =
  | { kind: "searching" }
  | { kind: "issuing" }
  | { kind: "issued"; payload: string; petName: string }
  | { kind: "error"; message: string };

export function BlankTagAssign() {
  const [stage, setStage] = useState<Stage>({ kind: "searching" });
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

  function assign(pet: TaggablePet) {
    setStage({ kind: "issuing" });

    startTransition(async () => {
      const result = await issueTag(pet.id);

      if (result.status !== "success" || !result.payload) {
        setStage({ kind: "error", message: result.message });
        return;
      }

      setStage({ kind: "issued", payload: result.payload, petName: pet.name });
    });
  }

  if (stage.kind === "issued") {
    return (
      <Card className="border-warning/50 mt-3">
        <p className="text-warning text-sm font-semibold">
          Write this to the tag now — for {stage.petName}
        </p>
        <p className="text-text-muted mt-1 text-xs">
          Shown once and never again. Only a hash is stored, so this cannot be recovered — if you
          lose it, deactivate the tag and issue another.
        </p>

        <code
          className="border-border-base bg-surface-sunken mt-2 block overflow-x-auto rounded-lg border p-3 font-mono text-xs break-all"
          tabIndex={0}
          aria-label="Tag payload to write"
        >
          {stage.payload}
        </code>

        {/*
          The same writer the pet's record uses. The tag is already against the
          phone at this point, which is the whole reason for starting here.
        */}
        <TagWriter payload={stage.payload} />

        <p className="text-text-subtle mt-2 text-xs">
          Then scan it again on this screen to verify it. Until that succeeds the tag stays issued,
          not active.
        </p>
      </Card>
    );
  }

  return (
    <Card className="mt-3">
      <h3 className="text-sm font-semibold">Assign this tag to a pet</h3>
      <p className="text-text-muted mt-1 text-xs">
        It belongs to nothing yet. Find the animal it is for, and a code will be issued to write
        onto it.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <label htmlFor="tag-assign-search" className="sr-only">
          Search pets by name, breed or markings
        </label>
        <input
          id="tag-assign-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              search();
            }
          }}
          placeholder="Pet name, breed or markings"
          className="border-border-strong bg-surface-raised min-h-11 flex-1 rounded-lg border px-3 text-sm"
        />
        <button
          type="button"
          onClick={search}
          disabled={pending || query.trim().length < 2}
          className="bg-primary text-primary-fg hover:bg-primary-hover inline-flex min-h-11 items-center rounded-lg px-3.5 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Searching…" : "Search"}
        </button>
      </div>

      {stage.kind === "error" ? (
        <p role="alert" className="text-danger mt-2 text-sm">
          {stage.message}
        </p>
      ) : null}

      {matches?.length === 0 ? (
        <p className="text-text-muted mt-3 text-sm">
          No pets match that. Register the animal first, then come back to its tag.
        </p>
      ) : null}

      {matches && matches.length > 0 ? (
        <ul className="divide-border-base border-border-base mt-3 divide-y rounded-lg border">
          {matches.map((pet) => (
            <li key={pet.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
              <span className="min-w-0">
                <span className="text-sm font-medium">{pet.name}</span>
                <span className="text-text-subtle ml-2 text-xs">
                  {pet.species} · {pet.ownerName}
                </span>
              </span>

              {/*
                A pet may hold only one live tag, enforced by a partial unique
                index. Saying so here — rather than letting the button fail —
                means the answer arrives before the tag is against the phone.
              */}
              {pet.hasLiveTag ? (
                <span className="text-text-subtle ml-auto text-xs">
                  Already has a live tag — replace it on the pet&apos;s record
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => assign(pet)}
                  disabled={pending || stage.kind === "issuing"}
                  className="border-border-strong hover:bg-surface-sunken ml-auto inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium disabled:opacity-60"
                >
                  {stage.kind === "issuing" ? "Issuing…" : `Assign to ${pet.name}`}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
