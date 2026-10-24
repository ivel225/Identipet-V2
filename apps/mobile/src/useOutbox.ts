import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { SyncStatusLabel, UserRole } from "@identipet/domain";
import { appliedEntityIds, drain, snapshot, type OutboxSnapshot } from "./outbox";
import { drainPhotos, pendingPhotoCount } from "./photos";
import { drainTagLinks, tagLinks } from "./tag-links";
import { drainOfflineTags } from "./offline-tags";
import { refreshStockQuietly } from "./stock-cache";
import { beginAttempt, complete, drainPerformance } from "./perf";
import { useReachable } from "./connectivity";

/**
 * Drives the outbox and reports its state to the UI.
 *
 * Connectivity uses `isInternetReachable`, not just `isConnected`. A phone
 * attached to a barangay hall's Wi-Fi with no working upstream reports
 * connected, and treating that as online means the queue spins through its
 * retry budget against a network that was never going to answer. This is the
 * same trap the web app avoids by preferring the framework's connectivity
 * check over `navigator.onLine`.
 */

const POLL_INTERVAL_MS = 15_000;

export interface OutboxState {
  status: SyncStatusLabel;
  online: boolean;
  syncing: boolean;
  snapshot: OutboxSnapshot;
  /** Photographs captured but not yet uploaded. */
  photosWaiting: number;
  /** Moves each time a drain lands records on the server. See `RevisionProvider`. */
  revision: number;
  /** Force a drain now, e.g. from a Retry button. Resolves to the queue as it stands after. */
  syncNow: () => Promise<OutboxSnapshot>;
  refresh: () => Promise<OutboxSnapshot>;
}

const EMPTY: OutboxSnapshot = { items: [], pending: 0, failed: 0, rejected: 0 };

export function useOutbox(options: {
  baseUrl: string;
  role: UserRole;
  /**
   * A live access token, fetched before each drain.
   *
   * A getter rather than a value because the outbox drains on a timer for as
   * long as the app is open, and a token captured once would be stale long
   * before the next sync. The session layer refreshes behind this and
   * de-duplicates concurrent callers.
   */
  getToken?: (baseUrl: string) => Promise<string | null>;
  /** Who is signed in: only their offline-numbered tags are sent. */
  profileId?: string | null;
}): OutboxState {
  const [snap, setSnap] = useState<OutboxSnapshot>(EMPTY);
  const [syncing, setSyncing] = useState(false);
  const [photosWaiting, setPhotosWaiting] = useState(0);
  const [revision, setRevision] = useState(0);

  // Kept in refs so the polling effect does not re-subscribe every time the
  // user edits the server address or switches role.
  //
  // Written in effects, never during render: a render-phase ref write is
  // unsafe under concurrent rendering, where React may discard and replay a
  // render — the same mistake ESLint caught in the web app's map component.
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const online = useReachable();
  const onlineRef = useRef(online);
  useEffect(() => {
    onlineRef.current = online;
  }, [online]);

  const refresh = useCallback(async () => {
    const current = await snapshot();
    setSnap(current);
    setPhotosWaiting(await pendingPhotoCount());
    return current;
  }, []);

  const syncNow = useCallback(async () => {
    if (!onlineRef.current) return refresh();
    setSyncing(true);
    try {
      /*
        The token is fetched per drain, not captured once.

        The outbox syncs on a timer for as long as the app is open, so a token
        read at mount would be long expired by the time a device regains
        signal — which is exactly when the queue matters most.
      */
      const identity = optionsRef.current;
      const accessToken = (await identity.getToken?.(identity.baseUrl)) ?? null;
      /*
        Timed as a sync, for performance timing — only when a batch is
        actually sent: the attempt starts with the request, so a drain with
        nothing due records nothing.
      */
      const sync: { attempt: ReturnType<typeof beginAttempt> } = { attempt: null };
      let result: Awaited<ReturnType<typeof drain>>;
      try {
        result = await drain({
          ...identity,
          accessToken,
          timing: {
            start: () => {
              sync.attempt = beginAttempt("sync_batch");
              sync.attempt?.startWrite();
            },
            end: (split) => {
              sync.attempt?.endWrite();
              sync.attempt?.setServerSplit("write", split ?? null);
            },
          },
        });
      } catch (error) {
        // A drain that threw after sending is still a sync that was tried.
        complete(sync.attempt, "failed_error", "sync_error");
        throw error;
      }
      if (sync.attempt) {
        const attempt = sync.attempt;
        attempt.setBatchSize(result.attempted);
        const landed = result.applied + result.duplicate;
        if (result.offline) complete(attempt, "failed_offline");
        else if (landed > 0) complete(attempt, "success");
        else if (result.failed > 0) complete(attempt, "failed_error", "sync_failed");
        else if (result.rejected > 0) complete(attempt, "refused", "sync_rejected");
        else complete(attempt, "success");
      }
      // Only a drain that changed the server moves the revision. The poll
      // runs every 15 seconds, and reloading every list on every empty poll
      // would spend a field connection on answers that cannot have changed.
      if (result.applied > 0) setRevision((n) => n + 1);

      /*
        Photographs go after the operations, in the same pass.

        A picture is keyed to its pet_draft's operation id, so it can only be
        sent once that animal has a server id — which the drain above is what
        produces. Running them in the other order would leave every photograph
        waiting a whole cycle behind the animal it belongs to.
      */
      const applied = await appliedEntityIds();
      const photos = await drainPhotos({
        // The identity this sync started with, not the latest options: a
        // sign-in change mid-sync must not pair one person's token with
        // another's photographs, or send a token to a different server.
        ...identity,
        // Without this the upload carried only the development role header,
        // which a deployed server refuses: field photographs never arrived.
        accessToken,
        resolvePetId: (clientOperationId) => applied.get(clientOperationId),
      });
      // A photograph that landed changes its record: reload, as for records.
      if (photos.uploaded > 0) setRevision((n) => n + 1);

      // Blank tags numbered on this phone with no signal. Before the tag links,
      // so a link to one of them uses the ID it was actually registered under
      // — another phone may have synced the same ID first.
      const numbered = identity.profileId
        ? await drainOfflineTags({
            baseUrl: identity.baseUrl,
            role: identity.role,
            accessToken,
            profileId: identity.profileId,
          })
        : 0;

      // Collar tags chosen at registration, linked once their animal exists.
      const hadTagLinks = (await tagLinks()).some((link) => link.status === "pending");
      await drainTagLinks({
        baseUrl: identity.baseUrl,
        role: identity.role,
        accessToken,
        profileId: identity.profileId,
        resolvePetId: (clientOperationId) => applied.get(clientOperationId),
      });

      // Tag storage, saved on the phone for registering offline. After the
      // tag links, so a tag just linked is no longer offered — at once when
      // there were links to send, otherwise throttled. Not awaited, for the
      // same reason as the timings below.
      void refreshStockQuietly(
        { baseUrl: identity.baseUrl, role: identity.role, accessToken },
        { force: hadTagLinks || numbered > 0 },
      );

      // Performance test results, if any are waiting. Timings only.
      // Not awaited: a slow telemetry upload must not hold the sync open.
      void drainPerformance({ baseUrl: identity.baseUrl, role: identity.role, accessToken }).catch(
        () => undefined,
      );
    } catch (error) {
      // Even after a pass that threw, the count on screen is what is stored.
      await refresh();
      throw error;
    } finally {
      setSyncing(false);
    }
    return refresh();
  }, [refresh]);

  // Initial load.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Drain as soon as connectivity returns, then periodically while online.
  useEffect(() => {
    if (!online) return;

    void syncNow();
    const id = setInterval(() => void syncNow(), POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [online, syncNow]);

  // Field staff background the app constantly. Drain on return to foreground
  // rather than waiting out the poll interval.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && onlineRef.current) void syncNow();
    });
    return () => subscription.remove();
  }, [syncNow]);

  const status: SyncStatusLabel = !online
    ? "offline"
    : syncing
      ? "syncing"
      : snap.rejected > 0
        ? "conflict"
        : snap.failed > 0
          ? "failed"
          : snap.pending > 0
            ? "pending"
            : "online";

  return { status, online, syncing, snapshot: snap, photosWaiting, revision, syncNow, refresh };
}

export const STATUS_TEXT: Record<SyncStatusLabel, string> = {
  online: "All synced",
  offline: "Offline — captures are saved on this device",
  pending: "Waiting to send",
  syncing: "Sending…",
  conflict: "Needs attention",
  failed: "Retrying",
};
