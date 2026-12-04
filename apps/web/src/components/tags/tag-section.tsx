"use client";

import { useState, useTransition } from "react";
import { deactivateTag, linkTagToPet, replaceTagFromStorage, verifyTag } from "@/app/actions/tags";
import type { TagActionResult } from "@/app/actions/tags";
import { Card, TagBadge } from "@/components/ui/primitives";
import { CopyButton } from "@/components/ui/copy-button";
import { TagIdCombo } from "./tag-id-combo";
import { pilotDateOf } from "@identipet/domain";
import { DEFAULT_PAGE_SIZE, type NfcTag } from "@identipet/domain";
import { ClientPagination } from "@/components/ui/client-pagination";
import { BlankTagAssign } from "@/components/scan/blank-tag-assign";
import type { WebTagReservation } from "@/lib/nfc/tag-write-flow";

/**
 * A pet's collar tag.
 *
 * Every collar comes from Tag storage. Assigning links a stock tag by its ID;
 * replacing retires the current tag and puts a stock tag in its place. This
 * screen never mints a code of its own any more — new codes are created only
 * by scanning a blank tag, so every tag that reaches an animal has been written
 * and read back first.
 *
 * The ID field does both jobs staff asked for: it offers the ready tags in
 * storage as suggestions, and it takes an ID typed straight off the plastic.
 * The server decides either way, so a suggestion is a convenience, never a
 * permission.
 */
export function TagSection({
  petId,
  petName,
  tags,
  canManage,
  stockTagLabels = [],
}: {
  petId: string;
  petName: string;
  tags: NfcTag[];
  canManage: boolean;
  /** IDs of stock tags ready to link, suggested in the ID fields. */
  stockTagLabels?: string[];
}) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<TagActionResult | null>(null);
  const [scannedBack, setScannedBack] = useState("");
  const [reasonFor, setReasonFor] = useState<{ id: string; kind: "replace" | "deactivate" } | null>(
    null,
  );
  const [reason, setReason] = useState("");
  const [linkId, setLinkId] = useState("");
  const [replacementId, setReplacementId] = useState("");
  const [requestedPage, setRequestedPage] = useState(1);
  const [completedWrite, setCompletedWrite] = useState<{
    reservation: WebTagReservation;
    message: string;
  } | null>(null);

  const live = tags.find((t) => t.status === "issued" || t.status === "active");
  const awaitingVerification = live?.status === "issued" ? live : null;
  const pageCount = Math.max(1, Math.ceil(tags.length / DEFAULT_PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const visibleTags = tags.slice(
    (currentPage - 1) * DEFAULT_PAGE_SIZE,
    currentPage * DEFAULT_PAGE_SIZE,
  );

  function run(fn: () => Promise<TagActionResult>) {
    startTransition(async () => {
      const next = await fn();
      setResult(next);
      if (next.status === "success") {
        setReasonFor(null);
        setReason("");
        setScannedBack("");
        setLinkId("");
        setReplacementId("");
      }
    });
  }

  const storageHint =
    stockTagLabels.length > 0
      ? `${stockTagLabels.length} ready in Tag storage. Choose one, or type the ID on the tag.`
      : "No tags are ready in Tag storage. Scan a blank tag on the Scan page, or type the ID on a confirmed tag.";

  return (
    <section aria-labelledby="tags">
      <h2 id="tags" className="mb-2 text-sm font-semibold">
        Collar tag
      </h2>

      {canManage && !live ? (
        <>
          <div className="mb-3">
            <TagIdCombo
              id="tag-link-id"
              label="Link a tag from storage"
              value={linkId}
              onChange={setLinkId}
              options={stockTagLabels}
              hint={storageHint}
              action={
                <button
                  type="button"
                  disabled={pending || !linkId.trim()}
                  onClick={() => run(() => linkTagToPet(petId, linkId))}
                  className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-3.5 text-sm font-medium disabled:opacity-60"
                >
                  Link tag
                </button>
              }
            />
          </div>
          <BlankTagAssign
            petId={petId}
            petName={petName}
            buttonLabel="Write new NFC tag"
            showWriteAnother={false}
            onSuccess={(reservation, message) => setCompletedWrite({ reservation, message })}
            instanceId="pet-new-tag-writer"
          />
        </>
      ) : null}

      {result ? (
        <div
          role="status"
          className={`mb-3 rounded-lg border p-3 text-sm ${
            result.status === "success"
              ? "border-success/40 bg-success-soft text-success"
              : "border-danger/40 bg-danger-soft text-danger"
          }`}
        >
          {result.message}
        </div>
      ) : null}

      {completedWrite ? (
        <Card className="border-success/40 bg-success-soft mb-3 border p-4" role="status">
          <p className="text-success text-sm font-semibold">{completedWrite.message}</p>
          <p className="text-text my-2 font-mono text-2xl font-bold tracking-wide">
            {completedWrite.reservation.label}
          </p>
          <CopyButton
            value={completedWrite.reservation.label}
            label={`tag ID ${completedWrite.reservation.label}`}
          />
        </Card>
      ) : null}

      {/*
        Verification, for a tag still waiting to be read back. Tags linked from
        storage arrive already confirmed; this remains for any tag issued before
        storage existed, and for the field app's issue route.
      */}
      {canManage && awaitingVerification ? (
        <Card className="border-info/40 mb-3">
          <p className="text-sm font-semibold">Verify the tag</p>
          <p className="text-text-muted mt-1 text-xs">
            Scan the collar you just wrote and paste the code back. Until this succeeds the tag
            stays <strong>issued</strong>, not active — an unverified tag may never have reached
            hardware.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <label htmlFor="scanned-back" className="sr-only">
              Scanned tag code
            </label>
            <input
              id="scanned-back"
              value={scannedBack}
              onChange={(e) => setScannedBack(e.target.value)}
              placeholder="Paste the scanned code"
              autoComplete="off"
              spellCheck={false}
              className="border-border-strong bg-surface-raised min-h-11 min-w-0 flex-1 rounded-lg border px-3 font-mono text-sm"
            />
            <button
              type="button"
              disabled={pending || !scannedBack.trim()}
              onClick={() =>
                run(() =>
                  // Sent as scanned. The action parses it — stripping the
                  // prefix here duplicated the parser and put the rule in the
                  // one place a public endpoint cannot rely on.
                  verifyTag(awaitingVerification.id, scannedBack),
                )
              }
              className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
            >
              Confirm tag
            </button>
          </div>
        </Card>
      ) : null}

      {/* Replace (with a tag from storage) or deactivate. */}
      {reasonFor ? (
        <Card className="border-warning/40 mb-3">
          <p className="text-sm font-semibold">
            {reasonFor.kind === "replace" ? "Replace this tag" : "Deactivate this tag"}
          </p>

          {reasonFor.kind === "replace" ? (
            <div className="mt-2">
              <TagIdCombo
                id="tag-replacement-id"
                label="Replacement tag from storage"
                value={replacementId}
                onChange={setReplacementId}
                options={stockTagLabels}
                hint={`The current tag is retired and cannot go back into storage. ${storageHint}`}
              />
            </div>
          ) : null}

          <label htmlFor="tag-reason" className="text-text-muted mt-2 block text-xs">
            Why? This is recorded against the tag permanently.
          </label>
          <textarea
            id="tag-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            className="border-border-strong bg-surface-raised mt-2 w-full rounded-lg border p-3 text-sm"
          />
          {reasonFor.kind === "replace" ? (
            <BlankTagAssign
              replaceTagId={reasonFor.id}
              replacementReason={reason}
              petName={petName}
              buttonLabel="Write new NFC tag"
              disabled={reason.trim().length < 10 || pending}
              showWriteAnother={false}
              onSuccess={(reservation, message) => setCompletedWrite({ reservation, message })}
              instanceId="pet-replacement-tag-writer"
            />
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending || (reasonFor.kind === "replace" && !replacementId.trim())}
              onClick={() =>
                run(() =>
                  reasonFor.kind === "replace"
                    ? replaceTagFromStorage(reasonFor.id, replacementId, reason)
                    : deactivateTag(reasonFor.id, reason),
                )
              }
              className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
            >
              {reasonFor.kind === "replace" ? "Replace tag" : "Confirm deactivation"}
            </button>
            <button
              type="button"
              onClick={() => {
                setReasonFor(null);
                setReason("");
                setReplacementId("");
              }}
              className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium"
            >
              Cancel
            </button>
          </div>
        </Card>
      ) : null}

      <Card>
        {tags.length === 0 ? (
          <p className="text-text-muted text-sm">
            No tag has been linked to this pet.
            {canManage ? "" : " Ask veterinary staff to link one."}
          </p>
        ) : (
          <>
            <ul className="divide-border-base divide-y text-sm">
              {visibleTags.map((tag) => (
                <li key={tag.id} data-testid="tag-record" className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <TagBadge status={tag.status} />
                    {tag.label ? (
                      <>
                        <span data-testid="tag-label" className="font-mono text-xs font-semibold">
                          {tag.label}
                        </span>
                        {/*
                        The one value in this application that is routinely read
                        off a chip and typed somewhere else — into a form, into
                        a message about the animal wearing it. A dropped digit
                        in an ID that happens to exist points at the wrong
                        animal, which is worse than one that does not.
                      */}
                        <CopyButton value={tag.label} label={`tag ID ${tag.label}`} />
                      </>
                    ) : null}
                    <time dateTime={tag.issuedAt} className="text-text-subtle text-xs tabular-nums">
                      Issued {pilotDateOf(tag.issuedAt) ?? tag.issuedAt}
                    </time>
                    {tag.replacedTagId ? (
                      <span className="text-text-subtle text-xs">· replacement</span>
                    ) : null}

                    {canManage && (tag.status === "issued" || tag.status === "active") ? (
                      <span className="ml-auto flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setResult(null);
                            setReasonFor({ id: tag.id, kind: "replace" });
                          }}
                          className="text-primary min-h-11 text-sm hover:underline"
                        >
                          Replace
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setResult(null);
                            setReasonFor({ id: tag.id, kind: "deactivate" });
                          }}
                          className="text-danger min-h-11 text-sm hover:underline"
                        >
                          Deactivate
                        </button>
                      </span>
                    ) : null}
                  </div>
                  {tag.revokedReason ? (
                    <p className="text-text-muted mt-1 text-xs">{tag.revokedReason}</p>
                  ) : null}
                </li>
              ))}
            </ul>
            <ClientPagination
              page={currentPage}
              total={tags.length}
              noun="tag records"
              onPage={setRequestedPage}
            />
          </>
        )}
      </Card>
    </section>
  );
}
