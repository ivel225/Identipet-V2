import { Badge } from "./ui";
import type { ItemState } from "../outbox";
import { stateLabel } from "../local-records";

/** Pending, Syncing, Synced or Failed, for a record captured on this phone. */
export function SyncBadge({
  state,
  needsAttention,
}: {
  state: ItemState;
  needsAttention: boolean;
}) {
  const tone =
    state === "synced"
      ? "success"
      : state === "failed"
        ? "danger"
        : state === "syncing"
          ? "info"
          : "warning";
  return (
    <Badge tone={tone} mark={state === "synced" ? "dot" : "ring"}>
      {stateLabel({ state, needsAttention })}
    </Badge>
  );
}

/** A saved server copy: when it was last refreshed. */
export function SavedCopyBadge({ label }: { label: string }) {
  return (
    <Badge tone="neutral" mark="ring">
      {label}
    </Badge>
  );
}
