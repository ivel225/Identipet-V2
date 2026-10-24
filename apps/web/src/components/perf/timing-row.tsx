import type { ReactNode } from "react";
import type { TimingStats } from "@identipet/domain";

/** Fewer timings than this and the figures are shown, flagged as thin. */
export const SMALL_SAMPLE = 20;
const NUM = "py-2.5 pr-3 text-right tabular-nums";

export const ms = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)} ms`);

/**
 * One row of the timings table: a name, how many timings it is drawn from, the
 * median and the 95th percentile.
 *
 * Plain markup with no state, so the server-rendered table and the collapsible
 * request rows (split-rows.tsx) draw exactly the same row.
 */
export function TimingRow({
  name,
  note,
  stats,
  part = false,
  id,
  hidden,
  control,
}: {
  name: string;
  note?: string;
  stats: TimingStats;
  /** A share of the request above it: indented, lighter. */
  part?: boolean;
  id?: string;
  hidden?: boolean;
  /** Drawn before the name: the breakdown toggle on a request's own row. */
  control?: ReactNode;
}) {
  return (
    <tr id={id} hidden={hidden} className={part ? "text-text-muted" : ""}>
      <th
        scope="row"
        className={`py-2.5 pr-3 text-left ${part ? "pl-5 font-normal" : "font-medium"}`}
      >
        {control}
        {part ? <span aria-hidden="true">↳ </span> : null}
        {name}
        {note ? <span className="text-text-muted block text-xs font-normal">{note}</span> : null}
      </th>
      <td className={NUM}>
        {stats.count}
        {stats.count > 0 && stats.count < SMALL_SAMPLE ? (
          <span className="text-warning block text-xs font-medium">few scans</span>
        ) : null}
      </td>
      <td className={NUM}>{ms(stats.p50)}</td>
      <td className={NUM}>{ms(stats.p95)}</td>
    </tr>
  );
}
