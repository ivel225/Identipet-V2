"use client";

import { useId, useState } from "react";
import type { SplitStats } from "@identipet/domain";
import { ChevronRightMark } from "@/components/ui/icons";
import { TimingRow } from "./timing-row";

/**
 * A request's total, with its network, server and database shares folded away.
 *
 * Three requests with three shares each made the timings table twelve rows of
 * mostly dashes before anyone had a question to ask of it. Each request now
 * shows one row; its breakdown opens beneath it from the arrow beside its name,
 * for the request somebody is actually looking into.
 *
 * The shares are rendered and `hidden` rather than left out, so the table's
 * shape never changes underneath a screen reader and the toggle can point at
 * the rows it controls (`aria-controls`).
 */
export function SplitRows({
  name,
  note,
  split,
}: {
  name: string;
  note: string;
  split: SplitStats;
}) {
  const [open, setOpen] = useState(false);
  const base = useId();
  const ids = [`${base}-network`, `${base}-server`, `${base}-database`];

  return (
    <>
      <TimingRow
        name={name}
        note={note}
        stats={split.total}
        control={
          <button
            type="button"
            aria-expanded={open}
            aria-controls={ids.join(" ")}
            onClick={() => setOpen((was) => !was)}
            className="text-text-muted hover:text-text -my-2 mr-0.5 -ml-3 inline-grid size-11 place-items-center rounded-md align-middle"
          >
            <ChevronRightMark
              size={16}
              className={`transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
            />
            <span className="sr-only">
              {open ? "Hide" : "Show"} network, server and database times for {name}
            </span>
          </button>
        }
      />
      <TimingRow
        part
        id={ids[0]}
        hidden={!open}
        name="Network"
        note="Device to server and back (the total less the server)"
        stats={split.network}
      />
      <TimingRow
        part
        id={ids[1]}
        hidden={!open}
        name="Server"
        note="The server's whole handling"
        stats={split.server}
      />
      <TimingRow
        part
        id={ids[2]}
        hidden={!open}
        name="Database"
        note="Part of the server's time: queries and the hop to them"
        stats={split.database}
      />
    </>
  );
}
