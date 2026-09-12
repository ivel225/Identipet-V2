"use client";

import { useEffect, useState, type RefObject } from "react";

/**
 * Where a dropdown will actually fit on this screen.
 *
 * Every panel in this application that opens under a field had the same two
 * assumptions built into it: that it opens downwards, and that 16rem of it
 * will be visible. Neither holds on the phone this pilot runs on. The bottom
 * bar is fixed over the foot of the viewport, so a list that drops from a
 * field low on a long form ends up underneath it — the last options are
 * unreachable, and the list reads as cut off rather than as scrollable. The
 * barangay picker is the worst case: eighty options behind a bar.
 *
 * So the space is measured rather than assumed. The bar's own top edge is the
 * floor where it exists, the viewport's foot where it does not (it is hidden
 * on a desktop), and when there is more room above the field than below it,
 * the panel opens upwards instead.
 *
 * Re-measured on resize and on scroll — capturing, so a scroll inside any
 * ancestor is caught too — and whenever `watch` changes, which is how a list
 * that grows or shrinks as somebody types stays correctly placed.
 */

/** Clear of the field, and of whatever is below the panel. */
const GAP = 12;

/** Below this, dropping downwards is not worth doing; look upwards instead. */
const ROOM_FOR_A_FEW = 140;

const SMALLEST = 96;
const LARGEST = 288;

export interface DropPlacement {
  /** Open above the field rather than below it. */
  up: boolean;
  /** Pixels the panel may take, at most. */
  maxHeight: number;
}

export function useDropPlacement(
  open: boolean,
  field: RefObject<HTMLElement | null>,
  watch?: unknown,
): DropPlacement {
  const [placement, setPlacement] = useState<DropPlacement>({ up: false, maxHeight: LARGEST });

  useEffect(() => {
    if (!open) return;

    function measure() {
      const rect = field.current?.getBoundingClientRect();
      if (!rect) return;

      const bar = document.querySelector("[data-bottom-nav]")?.getBoundingClientRect();
      const floor = bar && bar.height > 0 ? bar.top : window.innerHeight;

      const below = floor - rect.bottom - GAP;
      const above = rect.top - GAP;
      /*
        Upwards only when downwards cannot hold a couple of options AND there
        is genuinely more room the other way. A panel that flips about while
        somebody types is worse than a short one.
      */
      const up = below < ROOM_FOR_A_FEW && above > below;

      setPlacement({
        up,
        maxHeight: Math.max(SMALLEST, Math.min(LARGEST, Math.round(up ? above : below))),
      });
    }

    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, field, watch]);

  return placement;
}

/**
 * Keeps the keyboard's position on screen.
 *
 * Arrowing past the fold should move the list, not leave the highlight
 * somewhere nobody can see — which is how a list of eighty barangays behaved
 * before this.
 */
export function useActiveOptionInView(open: boolean, optionId: string | undefined) {
  useEffect(() => {
    if (!open || !optionId) return;
    document.getElementById(optionId)?.scrollIntoView({ block: "nearest" });
  }, [open, optionId]);
}
