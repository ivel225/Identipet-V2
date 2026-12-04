"use client";

import { useState } from "react";
import {
  confirmScannedStockTag,
  issueStockTag,
  issueTag,
  replaceTagFromStorage,
  renameTag,
  verifyTag,
  type TagActionResult,
  type TaggablePet,
} from "@/app/actions/tags";
import { Card } from "@/components/ui/primitives";
import { PetChooser } from "@/components/tags/pet-chooser";
import { TagWriter } from "@/components/tags/tag-writer";
import type { WebTagReservation } from "@/lib/nfc/tag-write-flow";

function reservationFrom(result: TagActionResult): WebTagReservation {
  if (
    result.status !== "success" ||
    typeof result.tagId !== "string" ||
    typeof result.label !== "string" ||
    typeof result.payload !== "string"
  ) {
    throw new Error(result.message || "The tag ID could not be prepared.");
  }
  return { tagId: result.tagId, label: result.label, payload: result.payload };
}

/**
 * One-button web provisioning. This card is intentionally inert on mount:
 * the server issues a new tag only in the click handler passed to TagWriter.
 */
export function BlankTagAssign({
  buttonLabel = "Write new tag",
  petId,
  petName,
  allowPetChoice = false,
  replaceTagId,
  replacementReason,
  disabled = false,
  showWriteAnother = !petId && !replaceTagId,
  onSuccess,
  instanceId = "scan-tag-writer",
}: {
  buttonLabel?: string;
  /** Prebind the issued tag to an existing pet record. */
  petId?: string;
  petName?: string;
  /** Optional pet selection, available only from Scan / Tag storage. */
  allowPetChoice?: boolean;
  /** Existing tag to retire after the new stock tag has been written and verified. */
  replaceTagId?: string;
  replacementReason?: string;
  disabled?: boolean;
  showWriteAnother?: boolean;
  onSuccess?: (reservation: WebTagReservation, message: string) => void;
  /** Stable unique suffix for multiple writer cards rendered on one page. */
  instanceId?: string;
}) {
  const [chosen, setChosen] = useState<TaggablePet | null>(null);
  const [customLabel, setCustomLabel] = useState("");

  async function issue(): Promise<WebTagReservation> {
    const reserved = reservationFrom(petId ? await issueTag(petId) : await issueStockTag());
    const label = customLabel.trim();
    if (!label) return reserved;

    const renamed = await renameTag(reserved.tagId, label);
    if (renamed.status === "success" && renamed.label) {
      return { ...reserved, label: renamed.label };
    }

    const response = await fetch(`/api/tags/${encodeURIComponent(reserved.tagId)}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "release_unwritten" }),
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) {
      throw new Error(`${renamed.message} The unused tag reservation could not be released.`);
    }
    throw new Error(renamed.message || "That printed Tag ID could not be used.");
  }

  async function confirm(
    reservation: WebTagReservation,
    payload: string,
  ): Promise<TagActionResult> {
    if (petId) return verifyTag(reservation.tagId, payload);

    const intended = chosen ? { tagId: reservation.tagId, petId: chosen.id } : undefined;
    const confirmed = await confirmScannedStockTag(payload, intended);
    if (confirmed.status !== "success") return confirmed;

    if (!replaceTagId) return confirmed;
    if (!replacementReason || replacementReason.trim().length < 10) {
      return {
        status: "error",
        message: "Explain why the tag is being replaced, in at least 10 characters.",
      };
    }
    return replaceTagFromStorage(replaceTagId, reservation.label, replacementReason);
  }

  return (
    <Card className="border-warning/50 mt-3" data-testid={`tag-writer-${instanceId}`}>
      <details className="mb-2">
        <summary className="text-primary min-h-11 cursor-pointer py-2 text-sm font-medium">
          More options
        </summary>
        <div className="border-border-base space-y-3 border-t pt-3">
          {!petId && allowPetChoice ? (
            chosen ? (
              <div className="flex flex-wrap items-center gap-2" data-testid="chosen-pet">
                <p className="text-sm font-medium">Assign to {chosen.name}</p>
                <button
                  type="button"
                  onClick={() => {
                    setChosen(null);
                  }}
                  className="text-primary min-h-11 px-2 text-sm hover:underline"
                >
                  Clear pet
                </button>
              </div>
            ) : (
              <PetChooser
                idPrefix={instanceId + "-pet"}
                onChoose={(pet) => {
                  if (pet.hasLiveTag) return;
                  setChosen(pet);
                }}
              />
            )
          ) : null}
          <div>
            <label htmlFor={`${instanceId}-printed-id`} className="text-text-muted block text-xs">
              Custom pre-printed Tag ID (optional)
            </label>
            <input
              id={`${instanceId}-printed-id`}
              value={customLabel}
              onChange={(event) => setCustomLabel(event.target.value)}
              maxLength={32}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className="border-border-strong bg-surface-raised mt-1 min-h-11 w-full rounded-lg border px-3 font-mono text-sm"
            />
          </div>
        </div>
      </details>

      <TagWriter
        issue={issue}
        confirm={confirm}
        buttonLabel={buttonLabel}
        linkedPetName={petName ?? chosen?.name}
        showWriteAnother={showWriteAnother}
        onSuccess={onSuccess}
        disabled={disabled}
      />
    </Card>
  );
}
