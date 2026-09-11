"use client";

import { useCallback, useRef, useState } from "react";
import { useNfcSupport } from "@/lib/nfc/support";

/**
 * Write a freshly issued payload onto a blank NTAG215.
 *
 * The tags the office buys arrive empty. Until this existed the interface
 * showed the payload and said "write this to the tag now", leaving staff to
 * copy a 45-character string into a third-party NFC app — which is a
 * transcription step, on a value that is shown exactly once, for a record
 * nobody can recover if it goes wrong.
 *
 * ## What actually goes on the tag
 *
 * `identipet:v1:<128 random bits>` and nothing else. No name, no owner, no
 * contact number, no address, no database id. An NFC tag answers ANY phone
 * that comes near it with no authentication whatsoever, so a collar found in
 * the street — or simply passed in a market — hands its contents to whoever is
 * holding the reader. The token means nothing without an authenticated session
 * against this register, and a database id would mean something and be
 * enumerable besides.
 *
 * ## Why there is no "lock" button here
 *
 * Web NFC exposes `scan()` and `write()`. That is the whole API — there is no
 * call to make a tag read-only, and no raw access to the lock bytes that would
 * let one be set by hand. Locking an NTAG215 needs a native NFC library, so it
 * could only ever happen in the field app.
 *
 * The field app cannot do it YET either — it can read a tag and nothing more.
 * The copy below says exactly that, because the alternative is telling somebody
 * to go and use a feature that does not exist, which is worse than telling them
 * a tag is unlocked.
 */

type Phase =
  { kind: "idle" } | { kind: "writing" } | { kind: "written" } | { kind: "error"; message: string };

export function TagWriter({
  payload,
  allowOverwrite = false,
}: {
  payload: string;
  /**
   * Replace whatever the tag carries. Only for "Reuse this tag", where staff
   * have just been told the tag's code is unknown to the register and chosen
   * to rewrite it. Everywhere else a non-blank tag is refused.
   */
  allowOverwrite?: boolean;
}) {
  const support = useNfcSupport();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  const write = useCallback(async () => {
    setPhase({ kind: "writing" });

    try {
      const writer = new NDEFReader();
      const controller = new AbortController();
      abortRef.current?.abort();
      abortRef.current = controller;

      /*
        A `text` record, matching what the scan side reads.

        The reader takes the first text record and falls back to a URI; writing
        anything else would produce a tag this system could not resolve, which
        is the one failure that looks exactly like a faulty tag.

        `overwrite: false` refuses a tag that already carries data. Blank tags
        are what the office buys, so anything already written is either a tag
        belonging to another animal or one from a different system entirely —
        and silently replacing it would orphan whatever record pointed at it.
      */
      await writer.write(
        { records: [{ recordType: "text", data: payload }] },
        { overwrite: allowOverwrite, signal: controller.signal },
      );

      setPhase({ kind: "written" });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";

      setPhase({
        kind: "error",
        message:
          name === "NotAllowedError"
            ? "Permission to use NFC was refused. Allow it and try again."
            : name === "NotSupportedError"
              ? "This tag already carries data, so it was left alone. Use a blank tag."
              : "The tag could not be written. Hold the phone flat against it and try again.",
      });
    }
  }, [payload, allowOverwrite]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    setPhase({ kind: "idle" });
  }, []);

  if (support === "insecure") {
    return (
      <p className="text-text-subtle mt-2 text-xs">
        This page is not on a secure connection, so the browser will not let it write tags. Open
        IdentiPet over <code>https</code>, or write the payload above from a device that can.
      </p>
    );
  }

  if (support === "unsupported") {
    return (
      <p className="text-text-subtle mt-2 text-xs">
        This device cannot write tags — that needs Chrome on an NFC-capable Android phone. Copy the
        payload above into the field app, or write it from a phone that can.
      </p>
    );
  }

  return (
    <div className="mt-3">
      {phase.kind === "writing" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-text text-sm font-medium">
            Hold the blank tag against the back of the phone.
          </p>
          <button
            type="button"
            onClick={cancel}
            className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void write()}
          disabled={support === "checking"}
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-3.5 text-sm font-medium disabled:opacity-60"
        >
          {phase.kind === "written" ? "Write another tag" : "Write to tag"}
        </button>
      )}

      {phase.kind === "written" ? (
        <p role="status" className="text-success mt-2 text-sm font-medium">
          Written. Now scan it back below to verify it — until that succeeds the tag stays issued,
          not active.
        </p>
      ) : null}

      {phase.kind === "error" ? (
        <p role="alert" className="text-danger mt-2 text-sm">
          {phase.message}
        </p>
      ) : null}

      {/*
        Stated, not left to be discovered — and stated accurately.

        An earlier draft of this line said locking "needs the field app", which
        sends somebody to a feature nobody has built. A tag written here can be
        rewritten by anyone with a phone, and that is the true and useful thing
        to know.
      */}
      <p className="text-text-subtle mt-2 text-xs">
        This does not lock the tag — it can still be rewritten by any phone. Permanent locking is
        not possible from a browser and is not built yet.
      </p>
    </div>
  );
}
