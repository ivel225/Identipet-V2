import type { ScanResolution } from "@identipet/domain";
import type { OfflineIdentification } from "./offline-register";
import type { ItemReason, QueueItem } from "./outbox";

export const UNKNOWN_TAG_FIELD_MESSAGE =
  "Not registered. Ask Veterinary Staff to register this pet.";

/** "4 minutes ago", "3 hours ago", "2 days ago". */
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((now - at) / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** One sentence for a tag identified from the phone's saved register. */
export function describeOffline(found: OfflineIdentification, canRegister = true): string {
  const age = `This phone's copy of the register was updated ${ago(found.asOf)}.`;
  switch (found.resolution.result) {
    case "known":
      return `${found.resolution.pet.name} — identified from this phone's saved register. ${age}`;
    case "unassigned":
      return `This tag${found.resolution.label ? ` (${found.resolution.label})` : ""} is in storage, not on an animal. ${age}`;
    case "inactive":
      return `${found.resolution.detail} ${age}`;
    case "unauthorized":
      return `This tag is on an animal this account cannot open offline. ${age}`;
    default:
      return canRegister
        ? `This tag is not in this phone's saved register. It may have been issued since the last update; the office checks it when the scan is sent. ${age}`
        : `${UNKNOWN_TAG_FIELD_MESSAGE} ${age}`;
  }
}

export function describeIdentification(resolution: ScanResolution, canRegister = true): string {
  switch (resolution.result) {
    case "known":
      return `Identified when it reached the office: ${resolution.pet.name}${
        resolution.pet.breed ? ` (${resolution.pet.breed})` : ""
      }.`;
    case "unknown":
      return canRegister
        ? "Checked when it reached the office: this tag is not registered in IdentiPet."
        : `Checked when it reached the office: ${UNKNOWN_TAG_FIELD_MESSAGE}`;
    case "inactive":
      return "Checked when it reached the office: this tag is no longer active.";
    case "unassigned":
      return "Checked when it reached the office: this tag is in storage, not on an animal.";
    case "unauthorized":
      return "Checked when it reached the office: this account may not identify tags.";
    default:
      return "Checked when it reached the office: the tag could not be identified.";
  }
}

export function canCorrect(item: QueueItem, canRegister = true): boolean {
  return (
    canRegister &&
    item.state === "failed" &&
    item.needsAttention === true &&
    !item.correctedBy &&
    item.reason !== "forbidden" &&
    item.reason !== "parent_rejected" &&
    (item.operation.entity === "owner_draft" || item.operation.entity === "pet_draft")
  );
}

/** What a reason means for the person holding the phone, and what to do. */
export function reasonText(reason: ItemReason | undefined): string | null {
  switch (reason) {
    case undefined:
      return null;
    case "waiting_network":
      return "waiting for signal";
    case "waiting_credentials":
      return "sign in again to send";
    case "waiting_parent":
    case "parent_pending":
    case "parent_retryable":
      return "waiting for its household to be confirmed";
    case "backoff":
    case "server_error":
      return "the server had a problem; retrying by itself";
    case "rate_limited":
      return "the server asked to slow down; retrying by itself";
    case "uncertain":
      return "sent without an answer; will be checked and resent safely";
    case "awaiting_receipt":
      return "the office has it; confirming when it was stored";
    case "batch_refused":
      return "being sent on its own to find a problem";
    case "invalid_payload":
      return "incomplete or invalid; correct or discard it";
    case "invalid_reference":
      return "its household is not in the register; discard and capture again";
    case "forbidden":
      return "this account does not have permission to send it; discard it or ask the office";
    case "conflict":
      return "the record changed in the register meanwhile; open it with a signal, check it, and change it again";
    case "waiting_earlier_change":
      return "waiting for an earlier change to this record to be confirmed";
    case "earlier_change_rejected":
      return "an earlier change to this record was refused; discard this and change it again with a signal";
    case "parent_rejected":
      return "its household needs attention first";
    case "receipt_scope_mismatch":
      return "receipt named another account; report to the office";
    case "legacy_rejected":
      return "refused before the app was updated; correct or discard it";
  }
}
