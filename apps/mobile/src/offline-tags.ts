import { sealedList } from "./sealed-list";
import * as SecureStore from "expo-secure-store";
import { getRandomBytes, randomUUID } from "expo-crypto";
import { formatTagPayload, parseTagPayload, type UserRole } from "@identipet/domain";
import { serialise } from "./serial";
import { registerOfflineTag, type RequestIdentity } from "./api";
import type { QueueOwner } from "./queue-owner";
import { notifyQueued } from "./queue-events";
import { tagStore } from "./register-store";
import { normaliseDeployment, type StaffScope } from "./scope";

/**
 * Blank tags numbered on this phone while it had no signal.
 *
 * Numbering online, the server picks the next free ID and makes the chip code.
 * With no signal the phone does both: it makes the code (128 random bits, as
 * the server would), proposes an ID, writes the chip and reads it back. The
 * numbering waits here until the phone syncs, and is registered then.
 *
 * ## Two phones, one number
 *
 * Phones without signal cannot see each other's numbers, so two may propose
 * the same ID. The office's rule: the first to sync keeps it, and the other is
 * given the next free number by the server (migration 048). That tag's entry
 * then says `renumbered`, and the Queue tells its user to write the new ID on
 * the tag, and keeps saying so until they say they have. The chip itself is
 * not affected — the ID was never written to it — so the tag scans as before.
 *
 * ## Nothing to lose
 *
 *   * The numbering is saved BEFORE the chip is written, so a phone that dies
 *     between writing and saving still knows the code on that collar.
 *   * The chip code is kept in the Android Keystore (SecureStore), not with the
 *     rest of the queue, and deleted once the server has it. A stolen phone's
 *     app storage does not list codes that would clone collars.
 *   * Sending is safe to repeat: the same operation id and chip return the
 *     same tag, so a lost answer is just asked again.
 *
 * A refusal the server will repeat (a malformed ID, a code registered twice)
 * is final and shown with its reason; one that may pass (signed out, rate
 * limited, a server error) is tried again on the next sync.
 */

const STORAGE_KEY = "identipet.offlinetags.v1";
const tokenKey = (id: string) => `identipet.offlinetag.${id}`;

/**
 * Whose numbering this is, and for which server. Only sent while that person
 * is signed in to that server: a queue left by one account on a shared phone
 * must not register under the next one.
 */
export type OfflineTagOwner = QueueOwner;

export interface OfflineTag {
  /** The operation id: this numbering's identity on the server. */
  id: string;
  owner: OfflineTagOwner;
  /** The ID the phone proposed, possibly corrected to what is on the plastic. */
  proposedLabel: string;
  /**
   * How far the chip got: code made; being written (recorded BEFORE the write,
   * so a crash mid-write is never mistaken for "nothing written"); written; or
   * written and read back.
   */
  stage: "prepared" | "writing" | "written" | "confirmed";
  sync: "pending" | "registered" | "failed";
  /** Permanent server tag ID once registered. */
  tagId?: string;
  /** The ID the server registered it under — the proposed one, or its replacement. */
  label?: string;
  /** The proposed ID was taken, so `label` is a different one. */
  renumbered?: boolean;
  /**
   * The status the server holds. A tag synced before it was read back is
   * `issued` there; its read-back is sent on a later sync to make it `active`,
   * and the chip code is kept until then.
   */
  serverStatus?: "issued" | "active";
  /** The person has seen the renumbering and written the new ID on the tag. */
  acknowledged?: boolean;
  lastError?: string;
  createdAt: number;
}

/** The ID this tag goes by now: the registered one once synced, else the proposal. */
export function currentLabel(tag: OfflineTag): string {
  return tag.label ?? tag.proposedLabel;
}

/*
  Sealed on the device (sealed-list.ts): moved out of the plain
  `${STORAGE_KEY}` list on first read.
*/
const sealed = sealedList<OfflineTag>("offlinetags.v2", STORAGE_KEY);

async function read(): Promise<OfflineTag[]> {
  try {
    return await sealed.read();
  } catch {
    // A queue that will not open must not brick capture. The vault keeps its bytes.
    return [];
  }
}

async function write(items: OfflineTag[]): Promise<void> {
  await sealed.write(items);
}

const mutate = serialise(read, write);

function newToken(): string {
  return Array.from(getRandomBytes(16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Make a chip code and save the numbering, before anything is written.
 * Returns the payload to write to the chip.
 */
export async function prepareOfflineTag(
  proposedLabel: string,
  owner: OfflineTagOwner,
): Promise<{ id: string; payload: string }> {
  const id = randomUUID();
  const token = newToken();
  await SecureStore.setItemAsync(tokenKey(id), token);
  await mutate((items) => {
    items.push({
      id,
      owner,
      proposedLabel,
      stage: "prepared",
      sync: "pending",
      createdAt: Date.now(),
    });
  });
  return { id, payload: formatTagPayload(token) };
}

async function update(id: string, change: (tag: OfflineTag) => void): Promise<void> {
  await mutate((items) => {
    const tag = items.find((item) => item.id === id);
    if (tag) change(tag);
  });
}

/** Correct the proposed ID to what is printed on the plastic. Only before it is sent. */
export async function setOfflineTagLabel(id: string, proposedLabel: string): Promise<void> {
  await update(id, (tag) => {
    if (tag.sync === "pending") tag.proposedLabel = proposedLabel;
  });
}

/** Recorded before the chip is touched. See `stage`. */
export async function markOfflineTagWriting(id: string): Promise<void> {
  await update(id, (tag) => {
    if (tag.stage === "prepared") tag.stage = "writing";
  });
}

/** The write failed or was cancelled: nothing reached a chip. */
export async function markOfflineTagNotWritten(id: string): Promise<void> {
  await update(id, (tag) => {
    if (tag.stage === "writing") tag.stage = "prepared";
  });
}

export async function markOfflineTagWritten(id: string): Promise<void> {
  await update(id, (tag) => {
    if (tag.stage === "prepared" || tag.stage === "writing") tag.stage = "written";
  });
}

export async function markOfflineTagConfirmed(id: string): Promise<void> {
  await update(id, (tag) => {
    tag.stage = "confirmed";
  });
}

/**
 * A collar tapped on the Scan tab that this account numbered on this phone and
 * wrote but has not read back: the tap IS the read-back, so it is confirmed
 * here, with or without a signal. The write screen tells people they can do
 * exactly that ("or scan it on the Scan tab later"); offline, the tap used to
 * be logged as an unidentified scan instead, and the tag stayed unconfirmed.
 *
 * Matched by the chip code kept in the Keystore, so only a tag this phone
 * wrote can match. Returns the tag it confirmed, or null.
 */
export async function confirmOfflineTagByPayload(
  payload: string,
  who: { profileId: string; baseUrl: string },
): Promise<OfflineTag | null> {
  const parsed = parseTagPayload(payload);
  if (!parsed.ok) return null;
  const deployment = normaliseDeployment(who.baseUrl);
  const waiting = (await read()).filter(
    (tag) =>
      (tag.stage === "written" || tag.stage === "writing") &&
      tag.owner.profileId === who.profileId &&
      normaliseDeployment(tag.owner.baseUrl) === deployment,
  );
  for (const tag of waiting) {
    let token: string | null = null;
    try {
      token = await SecureStore.getItemAsync(tokenKey(tag.id));
    } catch {
      continue;
    }
    if (token !== null && token === parsed.token) {
      await markOfflineTagConfirmed(tag.id);
      return { ...tag, stage: "confirmed" };
    }
  }
  return null;
}

/** The person has written the new ID on a renumbered tag. */
export async function acknowledgeRenumber(id: string): Promise<void> {
  await update(id, (tag) => {
    tag.acknowledged = true;
  });
}

/**
 * Whether an offline-numbered tag is fully settled on the register (active, not
 * waiting for a renumber acknowledgement) and no longer needs Queue attention.
 * Interrupted writes synced as `issued` stay visible until scan-back activates them.
 */
export function isSettledOfflineTag(tag: OfflineTag): boolean {
  return (
    tag.sync === "registered" &&
    tag.serverStatus !== "issued" &&
    (!tag.renumbered || Boolean(tag.acknowledged))
  );
}

/** Whether an offline-numbered tag still needs a physical scan-back on the phone. */
export function offlineTagNeedsScanBack(tag: OfflineTag): boolean {
  return (
    tag.stage === "writing" ||
    tag.stage === "written" ||
    (tag.sync === "registered" && tag.serverStatus === "issued")
  );
}

/**
 * Every numbering still worth showing: waiting, refused, synced as unconfirmed
 * (`issued`) awaiting scan-back, or renumbered and not yet acknowledged.
 */
export async function offlineTags(): Promise<OfflineTag[]> {
  return (await read()).filter((tag) => !isSettledOfflineTag(tag));
}

/**
 * Local stock tags owned by this staff account on this server.
 * By default returns confirmed tags ready to link; pass `includeUnconfirmed: true`
 * for Tag Storage visibility of interrupted tags still awaiting scan-back.
 */
export async function localStockTags(
  who: { profileId: string; baseUrl: string },
  options: { includeUnconfirmed?: boolean; excludeIds?: ReadonlySet<string> } = {},
): Promise<OfflineTag[]> {
  const deployment = normaliseDeployment(who.baseUrl);
  return (await read()).filter((tag) => {
    if (tag.sync !== "pending") return false;
    if (tag.owner?.profileId !== who.profileId) return false;
    if (normaliseDeployment(tag.owner.baseUrl) !== deployment) return false;
    if (options.excludeIds?.has(tag.id)) return false;
    return (
      tag.stage === "confirmed" ||
      (Boolean(options.includeUnconfirmed) && (tag.stage === "writing" || tag.stage === "written"))
    );
  });
}

/** One numbering, settled ones included, for resolving a queued link. */
export async function offlineTag(id: string): Promise<OfflineTag | undefined> {
  return (await read()).find((tag) => tag.id === id);
}

/**
 * Drop a numbering that has not been registered. Its chip code goes with it, so
 * a collar already written with it will not resolve until it is numbered again.
 */
export async function discardOfflineTag(id: string): Promise<boolean> {
  // Being sent or held by an active NFC write: cannot drop while in flight.
  if (sending.has(id) || activeWrites.has(id)) return false;
  let dropped = false;
  await mutate((items) => {
    const index = items.findIndex((item) => item.id === id && item.sync !== "registered");
    if (index >= 0) {
      items.splice(index, 1);
      dropped = true;
    }
  });
  if (dropped) await SecureStore.deleteItemAsync(tokenKey(id)).catch(() => undefined);
  return dropped;
}

/**
 * Every printed ID this phone has seen, for proposing the next one offline.
 *
 * Three sources, because any one alone can be empty: the saved Tag storage
 * (only tags waiting in storage), the saved offline register (every tag the
 * person may see, linked ones included), and EVERY numbering made on this
 * phone, settled ones too. Before, only storage and the unsettled numberings
 * were used, so a phone with no saved storage proposed CDO-000001, and one
 * whose earlier numberings had settled proposed a number it had already used.
 */
export async function knownTagLabels(sources: {
  stock: readonly { label: string | null }[] | null;
  seen?: readonly (string | null)[];
  register: readonly (string | null)[];
  baseUrl?: string;
}): Promise<string[]> {
  const deployment = sources.baseUrl !== undefined ? normaliseDeployment(sources.baseUrl) : null;
  const own = (await read())
    .filter((tag) => deployment === null || normaliseDeployment(tag.owner.baseUrl) === deployment)
    .flatMap((tag) => [tag.proposedLabel, tag.label ?? null]);
  return [
    ...(sources.stock ?? []).map((row) => row.label),
    ...(sources.seen ?? []),
    ...sources.register,
    ...own,
  ].filter((label): label is string => typeof label === "string" && label.length > 0);
}

/** Printed IDs in the saved offline register, however old: any of them is taken. */
export async function registerTagLabels(scope: StaffScope | null): Promise<(string | null)[]> {
  if (!scope) return [];
  try {
    const saved = await tagStore<{ label: string | null }>().read(scope);
    return saved.items.map((row) => row.label);
  } catch {
    return [];
  }
}

/**
 * The next ID to propose: one past the highest CDO number this phone knows of.
 *
 * `known` is everything the phone has seen — the saved Tag storage and its own
 * offline numberings. It cannot know what other phones numbered meanwhile; a
 * clash is settled when they sync (see above).
 */
export function nextProposedLabel(known: readonly string[]): string {
  const highest = known.reduce((max, label) => {
    const match = label.trim().match(/^CDO-(\d{6,})$/i);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `CDO-${String(highest + 1).padStart(6, "0")}`;
}

/** Statuses the server will answer the same way however often it is asked. */
const FINAL = new Set([400, 403, 409, 422]);

/** Numberings with a request in flight, so a discard cannot pull one out from under it. */
const sending = new Set<string>();
const activeWrites = new Set<string>();

/** During an NFC attempt only a confirmed read-back or a recovered write may sync. */
export function holdOfflineTagWrite(id: string): () => void {
  activeWrites.add(id);
  return () => {
    activeWrites.delete(id);
    notifyQueued();
  };
}
let draining: Promise<number> | null = null;

type DrainIdentity = RequestIdentity & { role: UserRole; profileId: string };

/**
 * Send this person's numberings. Returns how many were registered this time.
 *
 * Sends what has reached a chip and is not yet registered, and the read-back of
 * one registered before it was confirmed. One drain at a time: a second call
 * while one runs gets the same answer, so two syncs cannot both send a tag and
 * then disagree about it.
 */
export function drainOfflineTags(options: DrainIdentity): Promise<number> {
  draining ??= drain(options).finally(() => {
    draining = null;
  });
  return draining;
}

async function drain(options: DrainIdentity): Promise<number> {
  const mine = (tag: OfflineTag) =>
    tag.owner?.profileId === options.profileId && tag.owner?.baseUrl === options.baseUrl;
  const canSend = (tag: OfflineTag) =>
    !activeWrites.has(tag.id) &&
    mine(tag) &&
    ((tag.sync === "pending" && tag.stage !== "prepared") ||
      (tag.sync === "registered" && tag.stage === "confirmed" && tag.serverStatus !== "active"));
  const ready = (await read()).filter(canSend);
  let registered = 0;

  for (const candidate of ready) {
    const tag = await offlineTag(candidate.id);
    if (!tag || !canSend(tag)) continue;
    sending.add(tag.id);
    try {
      let token: string | null;
      try {
        token = await SecureStore.getItemAsync(tokenKey(tag.id));
      } catch {
        await update(tag.id, (current) => {
          current.lastError =
            "Could not read the tag's code from secure storage right now. Will try again.";
        });
        continue;
      }
      if (!token) {
        await update(tag.id, (current) => {
          if (current.sync !== "pending") return;
          current.sync = "failed";
          current.lastError = "This phone no longer has the tag's code. Number the tag again.";
        });
        continue;
      }

      const result = await registerOfflineTag(
        {
          operationId: tag.id,
          payload: formatTagPayload(token),
          proposedLabel: tag.proposedLabel,
          confirmed: tag.stage === "confirmed",
        },
        options,
      );
      if (result.kind === "offline") return registered; // the rest next time

      if (result.kind === "registered") {
        if (tag.sync === "pending") registered += 1;
        await mutate((items) => {
          let current = items.find((item) => item.id === tag.id);
          // Gone from the list while in flight: the server has it, so it comes
          // back — its new ID may still need writing on the tag.
          if (!current) {
            current = { ...tag };
            items.push(current);
          }
          current.sync = "registered";
          if (result.tagId) current.tagId = result.tagId;
          current.label = result.label;
          current.renumbered = result.renumbered;
          current.serverStatus = result.status;
          delete current.lastError;
        });
        // The code is kept until the server has the read-back, which needs it.
        if (result.status === "active") {
          await SecureStore.deleteItemAsync(tokenKey(tag.id)).catch(() => undefined);
        }
      } else {
        const final = result.status !== undefined && FINAL.has(result.status);
        await update(tag.id, (current) => {
          if (final && current.sync === "pending") current.sync = "failed";
          current.lastError = result.message;
        });
      }
    } finally {
      sending.delete(tag.id);
    }
  }
  return registered;
}
