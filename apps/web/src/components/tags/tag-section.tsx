"use client";

import { useState, useTransition } from "react";
import { deactivateTag, linkTagToPet, replaceTagFromStorage, verifyTag } from "@/app/actions/tags";
import type { TagActionResult } from "@/app/actions/tags";
import { Card, TagBadge } from "@/components/ui/primitives";
import { pilotDateOf, TAG_LABEL_MAX } from "@identipet/domain";
import type { NfcTag } from "@identipet/domain";

/**
 * A pet's collar tag.
 *
 * Every collar comes from Tag Storage. Assigning links a stock tag by its ID;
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
  tags,
  canManage,
  stockTagLabels = [],
}: {
  petId: string;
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

  const live = tags.find((t) => t.status === "issued" || t.status === "active");
  const awaitingVerification = live?.status === "issued" ? live : null;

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
      ? `${stockTagLabels.length} ready in Tag Storage. Choose one, or type the ID on the tag.`
      : "No tags are ready in Tag Storage. Scan a blank tag on the Scan page, or type the ID on a confirmed tag.";

  return (
    <section aria-labelledby="tags">
      <h2 id="tags" className="mb-2 text-sm font-semibold">
        Collar tag
      </h2>

      {/* One shared list, so both ID fields suggest the same ready tags. */}
      <datalist id="stock-tag-ids">
        {stockTagLabels.map((id) => (
          <option key={id} value={id} />
        ))}
      </datalist>

      {canManage && !live ? (
        <div className="mb-3">
          <label htmlFor="tag-link-id" className="block text-sm font-medium">
            Link a tag from storage
          </label>
          <div className="mt-1 flex flex-wrap gap-2">
            <input
              id="tag-link-id"
              list="stock-tag-ids"
              value={linkId}
              onChange={(event) => setLinkId(event.target.value)}
              placeholder="Choose or type an ID"
              maxLength={TAG_LABEL_MAX}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className="border-border-strong bg-surface-raised min-h-11 min-w-0 flex-1 rounded-lg border px-3 font-mono text-sm uppercase sm:max-w-xs"
            />
            <button
              type="button"
              disabled={pending || !linkId.trim()}
              onClick={() => run(() => linkTagToPet(petId, linkId))}
              className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-3.5 text-sm font-medium disabled:opacity-60"
            >
              Link tag
            </button>
          </div>
          <p className="text-text-subtle mt-1 text-xs">{storageHint}</p>
        </div>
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
              Verify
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
              <label htmlFor="tag-replacement-id" className="block text-sm font-medium">
                Replacement tag from storage
              </label>
              <input
                id="tag-replacement-id"
                list="stock-tag-ids"
                value={replacementId}
                onChange={(event) => setReplacementId(event.target.value)}
                placeholder="Choose or type an ID"
                maxLength={TAG_LABEL_MAX}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="border-border-strong bg-surface-raised mt-1 min-h-11 w-full rounded-lg border px-3 font-mono text-sm uppercase sm:max-w-xs"
              />
              <p className="text-text-subtle mt-1 text-xs">
                The current tag is retired and cannot go back into storage. {storageHint}
              </p>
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
          <ul className="divide-border-base divide-y text-sm">
            {tags.map((tag) => (
              <li key={tag.id} data-testid="tag-record" className="py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2">
                  <TagBadge status={tag.status} />
                  {tag.label ? (
                    <span data-testid="tag-label" className="font-mono text-xs font-semibold">
                      {tag.label}
                    </span>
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
        )}

        <p className="border-border-base text-text-subtle mt-3 border-t pt-3 text-xs">
          Tag tokens are opaque and stored only as a hash. No owner, contact, address or medical
          information is ever written to a tag.
        </p>
      </Card>
    </section>
  );
}
