"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/primitives";
import { FormMessage } from "@/components/forms/fields";
import { MAX_IMAGE_BYTES, type FormState, IDLE_FORM_STATE } from "@identipet/domain";
import { downscaleForUpload } from "@/lib/photos/downscale";

/** Sizes as a person reads them, for the message after an upload. */
const kb = (bytes: number) => `${Math.round(bytes / 1024).toLocaleString()} kB`;

/**
 * The identification photograph.
 *
 * Rendered with a plain `<img>`, not `next/image`. The optimiser fetches the
 * source itself, server-side, without the viewer's session — so a private
 * photo either 401s or, worse, ends up in the optimiser's own cache where the
 * per-request permission check no longer applies. There is nothing to optimise
 * here anyway: one image, already size-limited, never cached.
 *
 * The upload posts raw bytes rather than multipart. The server decides what
 * the file is from its leading bytes and ignores the filename and
 * Content-Type, so a form encoding that carries both adds nothing but a
 * parsing step.
 */
export function PetPhoto({
  petId,
  photoId,
  petName,
  canEdit,
  canAdd = false,
}: {
  petId: string;
  photoId: string | null;
  petName: string;
  /** May replace or remove a photograph: `edit_verified_records`. */
  canEdit: boolean;
  /** May add the FIRST photograph — anybody, while the animal has none. */
  canAdd?: boolean;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<FormState>(IDLE_FORM_STATE);
  const [busy, setBusy] = useState(false);

  async function upload(chosen: File) {
    setBusy(true);
    setState(IDLE_FORM_STATE);
    try {
      /*
        Shrunk before it is sent, not after it arrives.

        A phone camera produces several megabytes for a picture displayed at a
        few hundred pixels, and on a barangay's mobile connection those bytes
        are the slow part. Doing it here means they never cross the network.

        It is allowed to fail: `downscaleForUpload` hands back the original on
        any browser that cannot do it, and the upload proceeds. Refusing a
        photograph because it could not be made smaller would trade the feature
        for its optimisation.

        It is NOT the metadata guard. Re-encoding through a canvas drops EXIF
        as a side effect, and nothing is allowed to rely on that — the server
        still strips it and still reports what it removed, because a client can
        send whatever bytes it likes.
      */
      const { file, resized, from, to } = await downscaleForUpload(chosen);

      const response = await fetch(`/api/pets/${petId}/photo`, {
        method: "POST",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file,
      });

      const body = (await response.json().catch(() => null)) as {
        message?: string;
        metadataSegmentsRemoved?: number;
      } | null;

      if (!response.ok) {
        setState({
          status: "error",
          message: body?.message ?? "That photograph was not accepted.",
        });
        return;
      }

      /*
        Say that the metadata was removed, rather than leaving it implied.

        The person uploading took the picture at the household and may well know
        their phone records location. Telling them it has been stripped is the
        difference between a promise in a privacy policy and something they
        watched happen.
      */
      const stripped = body?.metadataSegmentsRemoved ?? 0;
      /*
        Said out loud, for the same reason the metadata sentence is: a
        photograph stored smaller than the one somebody chose is a thing they
        should be told rather than discover when they zoom in.
      */
      const shrunk =
        resized && from && to ? ` Resized before upload: ${kb(from)} to ${kb(to)}.` : "";

      setState({
        status: "success",
        message:
          (stripped > 0
            ? `Photograph saved. ${stripped} metadata section${stripped === 1 ? "" : "s"} removed, including any location the camera recorded.`
            : "Photograph saved. It carried no embedded metadata.") + shrunk,
      });
      router.refresh();
    } catch {
      setState({
        status: "error",
        message: "The upload could not be sent. Check your connection.",
      });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    setBusy(true);
    setState(IDLE_FORM_STATE);
    try {
      const response = await fetch(`/api/pets/${petId}/photo`, { method: "DELETE" });
      if (!response.ok) {
        setState({ status: "error", message: "The photograph could not be removed." });
        return;
      }
      setState({ status: "success", message: "Photograph removed." });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mt-4" data-testid="pet-photo">
      <h3 className="text-sm font-semibold">Photograph</h3>

      {photoId ? (
        /*
          A plain <img>. next/image would fetch this server-side without the
          viewer's session, so a private photo either 401s or lands in the
          optimiser's cache where the per-request check no longer applies.
        */
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/api/photos/${photoId}`}
          alt={`${petName}, as photographed for identification`}
          className="border-border-base mt-2 max-h-64 w-full rounded-lg border object-contain"
        />
      ) : (
        <p className="text-text-muted mt-1 text-sm">
          No photograph on file. A picture is what identifies this animal once a collar is gone.
        </p>
      )}

      <FormMessage status={state.status} message={state.message} />

      {canEdit || (canAdd && !photoId) ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <label className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 cursor-pointer items-center rounded-lg border px-4 text-sm font-medium">
            {busy ? "Working…" : photoId ? "Replace photograph" : "Add a photograph"}
            <input
              ref={input}
              type="file"
              accept="image/jpeg,image/png"
              disabled={busy}
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
              }}
            />
          </label>

          {photoId && canEdit ? (
            <button
              type="button"
              onClick={() => void remove()}
              disabled={busy}
              className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium disabled:opacity-60"
            >
              Remove
            </button>
          ) : null}
        </div>
      ) : null}

      <p className="text-text-subtle mt-2 text-xs">
        JPEG or PNG, up to {Math.floor(MAX_IMAGE_BYTES / (1024 * 1024))} MB.
      </p>
    </Card>
  );
}
