"use client";

import { useState, useTransition } from "react";
import { deactivateTag, issueTag, linkTagToPet, replaceTag, verifyTag } from "@/app/actions/tags";
import type { TagActionResult } from "@/app/actions/tags";
import { Card, TagBadge } from "@/components/ui/primitives";
import { TagWriter } from "@/components/tags/tag-writer";
import { pilotDateOf, TAG_LABEL_MAX } from "@identipet/domain";
import type { NfcTag } from "@identipet/domain";

/**
 * Collar tag management.
 *
 * The one screen where a secret is briefly visible. When a tag is issued the
 * server returns the plaintext payload exactly once, for writing to the NTAG215
 * and printing as a QR fallback. It is never stored and cannot be retrieved
 * again, so the UI says so in as many words rather than letting someone
 * navigate away and discover it later.
 */
export function TagSection({
  petId,
  tags,
  canManage,
}: {
  petId: string;
  tags: NfcTag[];
  canManage: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<TagActionResult | null>(null);
  const [scannedBack, setScannedBack] = useState("");
  const [reasonFor, setReasonFor] = useState<{ id: string; kind: "replace" | "deactivate" } | null>(
    null,
  );
  const [reason, setReason] = useState("");
  // The ID printed on a stock tag, typed to link that tag to this pet.
  const [linkId, setLinkId] = useState("");
  const [copyState, setCopyState] = useState<{ kind: "success" | "error"; message: string } | null>(
    null,
  );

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
      }
    });
  }

  async function copyPayload(payload: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard is unavailable");
      await navigator.clipboard.writeText(payload);
      setCopyState({ kind: "success", message: "Tag payload copied." });
    } catch {
      setCopyState({
        kind: "error",
        message:
          "This browser cannot copy the payload. Select the value above and copy it manually.",
      });
    }
  }

  return (
    <section aria-labelledby="tags">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="tags" className="text-sm font-semibold">
          Collar tag
        </h2>
        {canManage && !live ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => issueTag(petId))}
            className="bg-primary text-primary-fg hover:bg-primary-hover inline-flex min-h-11 items-center rounded-lg px-3.5 text-sm font-medium disabled:opacity-60"
          >
            {pending ? "Issuing…" : "Issue a tag"}
          </button>
        ) : null}
      </div>

      {canManage && !live ? (
        <div className="mb-3">
          {/*
            Linking stock: a tag numbered and written at a desk, matched to this
            animal now it is here. Only a tag that has been scanned back can be
            linked, so a number that never reached a chip cannot become a collar.
          */}
          <label htmlFor="tag-link-id" className="block text-sm font-medium">
            Link a tag by its ID
          </label>
          <div className="mt-1 flex flex-wrap gap-2">
            <input
              id="tag-link-id"
              value={linkId}
              onChange={(event) => setLinkId(event.target.value)}
              placeholder="CDO-000001"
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
              className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium disabled:opacity-60"
            >
              Link tag
            </button>
          </div>
        </div>
      ) : null}

      {/* The one-time payload. */}
      {result?.payload ? (
        <Card className="border-warning/50 mb-3">
          <p className="text-warning text-sm font-semibold">Write this to the tag now</p>
          <p className="text-text-muted mt-1 text-xs">
            Shown once and never again. Only a hash is stored, so this cannot be recovered — if you
            lose it, deactivate the tag and issue another.
          </p>
          <code
            className="border-border-base bg-surface-sunken mt-2 block overflow-x-auto rounded-lg border p-3 font-mono text-xs break-all"
            tabIndex={0}
            aria-label="Tag payload to write"
          >
            {result.payload}
          </code>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const payload = result.payload;
                if (payload) void copyPayload(payload);
              }}
              className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
            >
              Copy payload
            </button>
            {copyState ? (
              <p
                role={copyState.kind === "error" ? "alert" : "status"}
                className={
                  copyState.kind === "error" ? "text-danger text-xs" : "text-success text-xs"
                }
              >
                {copyState.message}
              </p>
            ) : null}
          </div>
          {/*
            The write itself, where the payload is — not on a later screen.

            The value is shown exactly once and cannot be recovered, so any
            step that involves carrying it somewhere else is a step where a
            tag gets lost.
          */}
          <TagWriter payload={result.payload} />

          <p className="text-text-subtle mt-2 text-xs">
            Print the same value as a QR code on the tag so it can still be identified when NFC is
            unavailable.
          </p>
        </Card>
      ) : null}

      {result && !result.payload ? (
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

      {/* Verification step. */}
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
              className="bg-primary text-primary-fg hover:bg-primary-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
            >
              Verify
            </button>
          </div>
        </Card>
      ) : null}

      {/* Reason prompt for replace / deactivate. */}
      {reasonFor ? (
        <Card className="border-warning/40 mb-3">
          <p className="text-sm font-semibold">
            {reasonFor.kind === "replace" ? "Replace this tag" : "Deactivate this tag"}
          </p>
          <label htmlFor="tag-reason" className="text-text-muted mt-1 block text-xs">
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
              disabled={pending}
              onClick={() =>
                run(() =>
                  reasonFor.kind === "replace"
                    ? replaceTag(reasonFor.id, reason)
                    : deactivateTag(reasonFor.id, reason),
                )
              }
              className="bg-primary text-primary-fg hover:bg-primary-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
            >
              {reasonFor.kind === "replace" ? "Issue replacement" : "Confirm deactivation"}
            </button>
            <button
              type="button"
              onClick={() => {
                setReasonFor(null);
                setReason("");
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
            No tag has been issued for this pet.
            {canManage ? "" : " Ask veterinary staff to issue one."}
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
                        onClick={() => setReasonFor({ id: tag.id, kind: "replace" })}
                        className="text-primary min-h-11 text-sm hover:underline"
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        onClick={() => setReasonFor({ id: tag.id, kind: "deactivate" })}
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
