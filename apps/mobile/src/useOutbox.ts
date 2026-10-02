import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useNetworkState } from "expo-network";
import type { SyncStatusLabel, UserRole } from "@identipet/domain";
import { appliedEntityIds, drain, snapshot, type OutboxSnapshot } from "./outbox";
import { drainPhotos, pendingPhotoCount } from "./photos";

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
  /** Force a drain now, e.g. from a Retry button. */
  /** Moves each time a drain lands records on the server. See `RevisionProvider`. */
  revision: number;
  syncNow: () => Promise<void>;
  refresh: () => Promise<void>;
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
}): OutboxState {
  const network = useNetworkState();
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

  const online = network.isInternetReachable ?? network.isConnected ?? false;
  const onlineRef = useRef(online);
  useEffect(() => {
    onlineRef.current = online;
  }, [online]);

  const refresh = useCallback(async () => {
    setSnap(await snapshot());
    setPhotosWaiting(await pendingPhotoCount());
  }, []);

  const syncNow = useCallback(async () => {
    if (!onlineRef.current) {
      await refresh();
      return;
    }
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
      const result = await drain({ ...identity, accessToken });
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
      await drainPhotos({
        ...optionsRef.current,
        resolvePetId: (clientOperationId) => applied.get(clientOperationId),
      });
    } finally {
      setSyncing(false);
      await refresh();
    }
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
