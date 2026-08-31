import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useNetworkState } from "expo-network";
import type { SyncStatusLabel, UserRole } from "@identipet/domain";
import { drain, snapshot, type OutboxSnapshot } from "./outbox";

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
  /** Force a drain now, e.g. from a Retry button. */
  syncNow: () => Promise<void>;
  refresh: () => Promise<void>;
}

const EMPTY: OutboxSnapshot = { items: [], pending: 0, failed: 0, rejected: 0 };

export function useOutbox(options: { baseUrl: string; role: UserRole }): OutboxState {
  const network = useNetworkState();
  const [snap, setSnap] = useState<OutboxSnapshot>(EMPTY);
  const [syncing, setSyncing] = useState(false);

  // Kept in a ref so the polling effect does not need to re-subscribe every
  // time the user edits the server address or switches role.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const online = network.isInternetReachable ?? network.isConnected ?? false;
  const onlineRef = useRef(online);
  onlineRef.current = online;

  const refresh = useCallback(async () => {
    setSnap(await snapshot());
  }, []);

  const syncNow = useCallback(async () => {
    if (!onlineRef.current) {
      await refresh();
      return;
    }
    setSyncing(true);
    try {
      await drain(optionsRef.current);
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

  return { status, online, syncing, snapshot: snap, syncNow, refresh };
}

export const STATUS_TEXT: Record<SyncStatusLabel, string> = {
  online: "All synced",
  offline: "Offline — captures are saved on this device",
  pending: "Waiting to send",
  syncing: "Sending…",
  conflict: "Needs attention",
  failed: "Retrying",
};
