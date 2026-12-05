import { sealedList } from "./sealed-list";
import { queueOwner, sendableBy, type QueueOwner } from "./queue-owner";
import { randomUUID } from "expo-crypto";
import { serialise } from "./serial";
import { Directory, File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { PHOTO_JPEG_QUALITY, resizeTarget } from "./photo-size";
import { sanitiseImage, type UserRole } from "@identipet/domain";
import { identityHeaders } from "./api";

/**
 * Identification photographs, captured in the field.
 *
 * Two things make this more than a file upload.
 *
 * **The metadata is stripped on the DEVICE, not just on the server.** A phone
 * writes the household's GPS into the picture's EXIF without anyone choosing
 * to. Stripping it only on arrival would leave the coordinates sitting in the
 * phone's own storage for as long as the queue takes to drain — hours, if
 * there is no signal, which is the normal case. The same `sanitiseImage` the
 * server runs is a pure function in `@identipet/domain`, so the device runs it
 * before the bytes are written anywhere.
 *
 * **A photo cannot ride in the sync batch.** That batch is JSON, and base64 of
 * a photograph would bloat every retry of every other operation queued beside
 * it. So photos queue separately, keyed to the `pet_draft` operation they
 * belong to, and upload once that pet has a server id — the same
 * wait-for-the-owner shape the rest of the offline model uses.
 */

const STORAGE_KEY = "identipet.photoqueue.v1";
const PHOTO_DIR = "identipet-photos";

export interface QueuedPhoto {
  id: string;
  /** Who took it; only uploaded while they are signed in. See queue-owner.ts. */
  owner?: QueueOwner;
  /**
   * The pet_draft operation this belongs to, for an animal captured in the
   * field. It has no server id yet, so the drain resolves one later.
   *
   * Absent when the photograph was taken on an animal that is ALREADY in the
   * register — from its record — in which case `petId` names it outright.
   */
  petClientOperationId?: string;
  /** An animal already in the register. Set instead of the operation above. */
  petId?: string;
  fileUri: string;
  byteLength: number;
  status: "pending" | "failed" | "done";
  attempts: number;
  nextAttemptAt: number;
  /**
   * Why the last try is being retried later. A wait the server asked for
   * (`rate_limited`) is never skipped; see `drainPhotos` `retryNow`.
   */
  retryReason?: "rate_limited" | "signed_out" | "server";
  lastError?: string;
}

const RATE_LIMITED_TEXT = "The office is busy. This will try again shortly.";

/** A wait the server asked for. Photographs saved before `retryReason` say so in their text. */
function isRateLimited(item: QueuedPhoto): boolean {
  return (
    item.retryReason === "rate_limited" ||
    (item.retryReason === undefined && item.lastError === RATE_LIMITED_TEXT)
  );
}

/*
  Sealed on the device (sealed-list.ts): moved out of the plain
  `${STORAGE_KEY}` list on first read.
*/
const sealed = sealedList<QueuedPhoto>("photoqueue.v2", STORAGE_KEY);

async function read(): Promise<QueuedPhoto[]> {
  try {
    return await sealed.read();
  } catch {
    // A queue that will not open must not brick capture. The vault keeps its bytes.
    return [];
  }
}

async function write(items: QueuedPhoto[]): Promise<void> {
  await sealed.write(items);
}

/**
 * Every read-modify-write on the photo queue, serialised. See `serialise`.
 *
 * The exposure here is WIDER than the outbox's, not narrower. That drain makes
 * one JSON request; this one uploads files, one round trip per photograph, so a
 * backlog draining over a municipal connection holds its snapshot for as long
 * as that takes. `enqueuePhoto` is called from the capture screen the moment
 * the next animal is photographed — squarely inside the window — and a lost
 * photograph cannot be recovered, because the animal has gone.
 */
const mutate = serialise(read, write);

/**
 * The folder photographs wait in, made if it is missing.
 *
 * It used to be made as a FILE: `new File(...).create()` where a `Directory`
 * was meant. The first photograph on a phone created an empty file with the
 * folder's name, every save into it failed after that, and the screen said
 * nothing — the photograph was simply never queued. A stray file left at that
 * path by such a build is removed here; `Paths.info` is asked first, so only a
 * file is ever deleted, never a folder.
 */
function photoDirectory(): Directory {
  const dir = new Directory(Paths.cache, PHOTO_DIR);
  const info = Paths.info(dir.uri);
  if (info.exists && info.isDirectory === false) new File(Paths.cache, PHOTO_DIR).delete();
  dir.create({ intermediates: true, idempotent: true });
  return dir;
}

export interface CaptureResult {
  ok: true;
  fileUri: string;
  byteLength: number;
  /** How many metadata sections were removed. Shown to the person capturing. */
  strippedSegments: number;
}

export type CaptureOutcome =
  CaptureResult | { ok: false; reason: string } | { ok: false; cancelled: true };

/**
 * Take or choose a photograph, strip its metadata, and store it on the device.
 *
 * `exif: false` asks the picker not to hand back the metadata; the sanitiser
 * then removes it from the bytes regardless, because that option governs what
 * the picker reports rather than what the file contains.
 */
export async function capturePhoto(source: "camera" | "library"): Promise<CaptureOutcome> {
  const permission =
    source === "camera"
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();

  if (!permission.granted) {
    return {
      ok: false,
      reason:
        source === "camera"
          ? "Camera permission was declined. The animal can still be recorded without a photograph."
          : "Photo library permission was declined.",
    };
  }

  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: "images",
    // Keep full quality from the picker so the picture is JPEG-encoded only once
    // during resizing below (at PHOTO_JPEG_QUALITY = 0.7).
    quality: 1,
    exif: false,
    allowsEditing: false,
  };

  const result =
    source === "camera"
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);

  if (result.canceled || !result.assets[0]) return { ok: false, cancelled: true };

  /*
    Scale down before anything is stored or sent (photo-size.ts), encoding JPEG
    once at 0.7. Delete both the picker's raw cache copy (which can still hold
    camera GPS EXIF) and the manipulator's intermediate file once the stripped
    copy is written.
  */
  const asset = result.assets[0];
  const tempUris = new Set<string>([asset.uri]);
  let uri = asset.uri;
  let storedUri: string | null = null;
  try {
    try {
      const target = resizeTarget(asset.width, asset.height);
      const context = ImageManipulator.manipulate(asset.uri);
      if (target) context.resize(target);
      const image = await context.renderAsync();
      const saved = await image.saveAsync({
        compress: PHOTO_JPEG_QUALITY,
        format: SaveFormat.JPEG,
      });
      uri = saved.uri;
      tempUris.add(saved.uri);
    } catch {
      // Keep the picker's copy; it is still sanitised and size-checked.
    }

    const picked = new File(uri);
    const raw = await picked.bytes();

    const sanitised = sanitiseImage(raw);
    if (!sanitised.ok) return { ok: false, reason: sanitised.reason };

    const target = new File(photoDirectory(), `${randomUUID()}.${sanitised.format}`);
    target.create({ overwrite: true });
    target.write(sanitised.bytes);
    storedUri = target.uri;

    return {
      ok: true,
      fileUri: target.uri,
      byteLength: sanitised.bytes.byteLength,
      strippedSegments: sanitised.strippedSegments,
    };
  } finally {
    for (const tempUri of tempUris) {
      if (tempUri === storedUri) continue;
      try {
        const tempFile = new File(tempUri);
        if (tempFile.exists) tempFile.delete();
      } catch {
        // Best-effort cleanup of cache copies.
      }
    }
  }
}

/** Queue a captured photograph against the animal it belongs to. */
export async function enqueuePhoto(input: {
  /** One of these two. The operation for a captured animal, or a known pet. */
  petClientOperationId?: string;
  petId?: string;
  fileUri: string;
  byteLength: number;
}): Promise<void> {
  const owner = queueOwner(); // now, before the queued write; see outbox.enqueue
  await mutate((items) => {
    items.push({
      id: randomUUID(),
      owner,
      petClientOperationId: input.petClientOperationId,
      petId: input.petId,
      fileUri: input.fileUri,
      byteLength: input.byteLength,
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    });
  });
}

export interface PhotoDrainResult {
  uploaded: number;
  waiting: number;
  failed: number;
}

/**
 * Upload every queued photograph whose animal now has a server id.
 *
 * `resolvePetId` maps a pet_draft's clientOperationId to the id the server
 * assigned it, which the outbox records when the operation is applied. A photo
 * whose animal has not synced yet is left alone — not an error, just not its
 * turn.
 *
 * Re-uploading a photograph the server already stored replaces it rather than
 * adding a second, so a retry after a lost response settles on one picture.
 * That is why this does not need its own idempotency key.
 */
/**
 * The 4xx codes that mean "not now" rather than "not this file".
 *
 * Everything else in the 4xx range is about the photograph itself — too large,
 * wrong type, an animal that no longer exists — and retrying it is spending
 * somebody's data to be told the same thing again.
 */
const RETRYABLE = new Set([401, 403, 408, 425, 429]);

export async function drainPhotos(options: {
  baseUrl: string;
  role: UserRole;
  resolvePetId: (clientOperationId: string) => string | undefined;
  timeoutMs?: number;
  /** The signed-in person's credential. */
  accessToken?: string | null;
  /** Who is signed in. Only their photographs, and ownerless ones, are sent. */
  profileId?: string | null;
  /**
   * Sync now, or the server just accepted something: photographs waiting after
   * a lost connection or a server failure go now instead of at their retry
   * time. A wait the server asked for (429) is kept, and while any photograph
   * is under one, none skips its wait.
   */
  retryNow?: boolean;
}): Promise<PhotoDrainResult> {
  const items = await read();
  const now = Date.now();
  const result: PhotoDrainResult = { uploaded: 0, waiting: 0, failed: 0 };
  const toldToWait = items.some(
    (item) => item.status === "pending" && isRateLimited(item) && item.nextAttemptAt > now,
  );
  let skipWaits = options.retryNow === true;
  /** Waiting out a retry time that may be skipped once one upload goes through. */
  const later: QueuedPhoto[] = [];
  const order = [...items];

  for (let index = 0; index < order.length; index++) {
    const item = order[index]!;
    if (item.status === "done") continue;
    if (!sendableBy(item.owner, options)) continue;
    /*
      `failed` is terminal, and this is what makes it so.

      Without this line "stop retrying" stopped nothing: the branches below set
      the status and left `nextAttemptAt` where it was, so a permanently
      refused photograph came due again on the very next drain and was
      re-uploaded on every one after that — spending a field worker's mobile
      data on a file the office will refuse identically every time. The comment
      claiming it stopped was right about the intention and wrong about the
      code. The item is kept, so the queue screen can still show what happened.
    */
    if (item.status === "failed") continue;
    if (item.nextAttemptAt > now) {
      if (toldToWait || isRateLimited(item)) continue;
      if (!skipWaits) {
        later.push(item);
        continue;
      }
    }

    /*
      A photograph taken on an existing record already names its animal. One
      taken during a capture names the operation that will create it, and waits
      here until the queue drains and the server answers with an id.
    */
    const petId =
      item.petId ??
      (item.petClientOperationId ? options.resolvePetId(item.petClientOperationId) : null);
    if (!petId) {
      result.waiting += 1;
      continue;
    }

    const file = new File(item.fileUri);
    if (!file.exists) {
      // The cache was cleared out from under us. Nothing to send and nothing
      // to retry — say so rather than looping on a file that will never exist.
      item.status = "failed";
      item.lastError = "The stored photograph is no longer on this device.";
      result.failed += 1;
      continue;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);

    try {
      const response = await fetch(
        `${options.baseUrl.replace(/\/$/, "")}/api/pets/${petId}/photo`,
        {
          method: "POST",
          headers: {
            "Content-Type": file.uri.endsWith(".png") ? "image/png" : "image/jpeg",
            ...identityHeaders(options),
          },
          body: await file.bytes(),
          signal: controller.signal,
        },
      );

      if (response.ok) {
        item.status = "done";
        result.uploaded += 1;
        // One went through: the server is reachable, so the rest go now too.
        if (!skipWaits) {
          skipWaits = true;
          order.push(...later.splice(0));
        }
        // The bytes are on the server now. Keeping a second copy of someone's
        // household on the phone serves nothing.
        file.delete();
      } else if (RETRYABLE.has(response.status)) {
        /*
          A 4xx that is not about the photograph.

          401 and 403 mean the session lapsed or the role changed — the phone
          is signed out, not holding a bad file — and this endpoint returns
          both. Filing those as "the office refused this photograph" blames the
          office for an expired token AND gives up on a picture that would
          upload fine after signing in again, which on a day of field capture
          is somebody's whole afternoon of animals with no photographs. 408 and
          429 say "later" in as many words.
        */
        item.attempts += 1;
        item.nextAttemptAt = now + Math.min(2 ** item.attempts * 1000, 5 * 60_000);
        item.retryReason = response.status === 429 ? "rate_limited" : "signed_out";
        item.lastError =
          response.status === 429
            ? RATE_LIMITED_TEXT
            : "Signed out. Sign in again and this will send itself.";
      } else if (response.status >= 400 && response.status < 500) {
        // The server refused this FILE — too large, wrong type, or an animal
        // that no longer exists — and will refuse it identically next time.
        item.status = "failed";
        item.lastError = `The office refused this photograph (${response.status}).`;
        result.failed += 1;
      } else {
        item.attempts += 1;
        item.nextAttemptAt = now + Math.min(2 ** item.attempts * 1000, 5 * 60_000);
        item.retryReason = "server";
        item.lastError = `Server responded ${response.status}.`;
      }
    } catch {
      item.attempts += 1;
      item.nextAttemptAt = now + Math.min(2 ** item.attempts * 1000, 5 * 60_000);
      item.retryReason = "server";
      item.lastError = "Could not reach the server.";
    } finally {
      clearTimeout(timeout);
    }
  }

  /*
    Merged into the queue AS IT IS NOW, not written back as the snapshot this
    drain started from.

    `settled` holds only the photographs this pass actually touched. Anything
    queued while the uploads were running is absent from it, so it survives
    untouched — which is the whole point. Matched by `id` rather than by
    position, because the list may have grown or been trimmed meanwhile.

    Uploaded photographs are dropped in the same pass, as before: the bytes are
    with the office and the local file is cache.
  */
  const settled = new Map(items.map((i) => [i.id, i]));

  await mutate((current) => {
    const merged = current
      .map((item) => settled.get(item.id) ?? item)
      .filter((i) => i.status !== "done");

    // Emptied in place: `mutate` writes the array it handed out, so rebinding
    // would write the untouched list.
    current.length = 0;
    current.push(...merged);
  });

  return result;
}

/** How many photographs are still waiting, for the queue screen. */
/**
 * Drop the queued photographs of animals whose capture was discarded.
 *
 * A picture keyed to a pet_draft that will never be sent would otherwise wait
 * forever for a server id — and keep a photograph of somebody's animal on the
 * phone for no reason. The files go too, best effort: a file already gone is
 * the outcome wanted.
 */
export async function discardPhotosFor(petOperationIds: readonly string[]): Promise<void> {
  if (petOperationIds.length === 0) return;
  const doomed = new Set(petOperationIds);
  const files: string[] = [];

  await mutate((items) => {
    const keep = items.filter((item) => {
      const drop =
        item.status !== "done" &&
        item.petClientOperationId !== undefined &&
        doomed.has(item.petClientOperationId);
      if (drop) files.push(item.fileUri);
      return !drop;
    });
    items.length = 0;
    items.push(...keep);
  });

  for (const uri of files) {
    try {
      const file = new File(uri);
      if (file.exists) file.delete();
    } catch {
      // Best effort. The queue entry is gone, which is what matters.
    }
  }
}

export async function pendingPhotoCount(): Promise<number> {
  return (await read()).filter((i) => i.status !== "done").length;
}

/** Photographs that have not reached the office: waiting, or refused. */
export async function pendingPhotos(): Promise<QueuedPhoto[]> {
  return (await read()).filter((i) => i.status !== "done");
}

/**
 * The pet operations a queued photograph still depends on.
 *
 * Passed to `clearCompleted` so tidying the sync queue cannot orphan a picture
 * that has not uploaded yet.
 */
export async function referencedPetOperations(): Promise<Set<string>> {
  return new Set(
    (await read())
      .filter((i) => i.status !== "done")
      .map((i) => i.petClientOperationId)
      .filter((operation): operation is string => typeof operation === "string"),
  );
}

/**
 * Move waiting photographs from a refused animal capture to its correction.
 *
 * Fixing and resending an animal queues a NEW capture (outbox
 * `resubmitCorrected`); its photographs were keyed to the refused one and
 * would otherwise wait for an animal that will never exist.
 */
export async function retargetPhotosFor(
  fromPetOperation: string,
  toPetOperation: string,
): Promise<void> {
  await mutate((items) => {
    for (const item of items) {
      if (item.status !== "done" && item.petClientOperationId === fromPetOperation) {
        item.petClientOperationId = toPetOperation;
      }
    }
  });
}
