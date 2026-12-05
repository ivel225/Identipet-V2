import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { SyncStatusLabel, UserRole } from "@identipet/domain";
import {
  appliedEntityIds,
  drain,
  snapshot,
  summarise as summariseQueue,
  workScope,
  type OutboxSnapshot,
} from "./outbox";
import { drainPhotos, pendingPhotos } from "./photos";
import { queueOwner, sendableBy } from "./queue-owner";
import { drainTagLinks, tagLinks } from "./tag-links";
import { drainOfflineTags, offlineTags } from "./offline-tags";
import { refreshStockQuietly } from "./stock-cache";
import { beginAttempt, complete, drainPerformance } from "./perf";
import { useNetwork } from "./connectivity";
import { onQueued } from "./queue-events";
import { currentGeneration, isCurrentGeneration, scopeId, type StaffScope } from "./scope";
import { sendSyncLogs } from "./sync-log-upload";
import { refreshOfflineRegister, registerStatus, type RegisterStatus } from "./offline-register";
import {
  listRuns,
  observe,
  summarise as summariseRun,
  update as updateRuns,
  type RunSummary,
} from "./sync-runs";

/**
 * Drives the outbox and reports its state to the UI.
 *
 * ## When it sends
 *
 *   * on a confirmed reconnect (and the reconnect run is opened first, so its
 *     members and restoration time are written before anything is sent),
 *   * on return to the foreground,
 *   * every 15 seconds while online (`POLL_INTERVAL_MS`),
 *   * straight after a capture, and from the Queue's retry button.
 *
 * All of these call `syncNow`, and there is ONE sync per account and server at
 * a time: a trigger during a sync joins it and asks for one more pass, rather
 * than starting a second one that would double-count attempts or race the
 * first for the same items. `drain` enforces the same rule underneath.
 *
 * ## Whose work
 *
 * Only the signed-in account's own queue (it is sealed per account and server).
 * A sync started for one account finishes writing into that account's queue;
 * results arriving after a sign-out or switch touch only that store and never
 * the screen of whoever is signed in now.
 */

const POLL_INTERVAL_MS = 15_000;

export interface QueueTotals {
  /** Household locations queued, part of the outbox but outside the headline metric. */
  locations: number;
  photos: number;
  tagLinks: number;
  offlineTags: number;
}

export interface OutboxState {
  status: SyncStatusLabel;
  online: boolean;
  syncing: boolean;
  snapshot: OutboxSnapshot;
  /** Photographs captured but not yet uploaded. */
  photosWaiting: number;
  /** Everything waiting outside the main records, so "All synced" is never premature. */
  totals: QueueTotals;
  /** The latest reconnect run, summarised (counts only), and the one before it. */
  runs: RunSummary[];
  lastSuccessAt: string | null;
  /** The phone's saved copy of the register, for offline use; null if none yet. */
  register: RegisterStatus | null;
  /**
   * Moves each time a sync lands records, offline-numbered tags or tag links on
   * the server. See `RevisionProvider`.
   */
  revision: number;
  scope: StaffScope;
  /**
   * Force a sync now, e.g. from a Retry button. Resolves to the queue as it
   * stands after. `retryNow` (the Queue's Sync now button) also sends items
   * still waiting out a retry time after a lost connection or a server
   * failure; a wait the server asked for (429) is kept.
   */
  syncNow: (options?: SyncNowOptions) => Promise<OutboxSnapshot>;
  refresh: () => Promise<OutboxSnapshot>;
}

export interface SyncNowOptions {
  /** Skip retry waits after a lost connection or a server failure. See `drain`. */
  retryNow?: boolean;
}

const EMPTY = summariseQueue([], null);
const NO_TOTALS: QueueTotals = { locations: 0, photos: 0, tagLinks: 0, offlineTags: 0 };

export function useOutbox(options: {
  baseUrl: string;
  role: UserRole;
  /** A live access token, fetched before each sync (it may refresh). */
  getToken?: (baseUrl: string) => Promise<string | null>;
  profileId?: string | null;
  /** The signed-in account and server; null for development guest mode. */
  scope?: StaffScope | null;
}): OutboxState {
  const [snap, setSnap] = useState<OutboxSnapshot>(EMPTY);
  const [syncing, setSyncing] = useState(false);
  const [photosWaiting, setPhotosWaiting] = useState(0);
  const [failedElsewhere, setFailedElsewhere] = useState(0);
  const [totals, setTotals] = useState<QueueTotals>(NO_TOTALS);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [register, setRegister] = useState<RegisterStatus | null>(null);

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const scope = options.scope ?? workScope();
  const scopeKey = scopeId(scope);
  const scopeRef = useRef(scope);
  useEffect(() => {
    scopeRef.current = scope;
    // The saved register's age, so an offline start can say how old it is.
    let live = true;
    void registerStatus(scope)
      .then((saved) => {
        if (live) setRegister(saved);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  const network = useNetwork();
  const online = network.online;
  const onlineRef = useRef(online);
  useEffect(() => {
    onlineRef.current = online;
  }, [online]);

  const refresh = useCallback(async () => {
    const forScope = scopeRef.current;
    const generation = currentGeneration();
    const current = await snapshot(forScope);
    const [photos, links, numbered, storedRuns] = await Promise.all([
      pendingPhotos(),
      tagLinks(),
      offlineTags(),
      listRuns(forScope).catch(() => []),
    ]);
    // A read for an account that is no longer signed in is not shown.
    if (!isCurrentGeneration(generation) || scopeId(forScope) !== scopeId(scopeRef.current)) {
      return current;
    }
    setSnap(current);
    /*
      The photograph, tag-link and offline-tag queues are shared stores, so
      they are counted for THIS account only. Another officer's items never
      move this person's status line or numbers.
    */
    const identity = optionsRef.current;
    const mine = (owner: Parameters<typeof sendableBy>[0]) =>
      sendableBy(owner, {
        profileId: identity.profileId ?? null,
        baseUrl: queueOwner()?.baseUrl ?? identity.baseUrl,
      });
    const myPhotos = photos.filter((photo) => mine(photo.owner)).length;
    setPhotosWaiting(myPhotos);
    const failedLinks = links.filter((l) => l.status === "failed" && mine(l.owner)).length;
    const failedTags = numbered.filter(
      (t) => t.sync === "failed" && t.stage !== "prepared" && mine(t.owner),
    ).length;
    setFailedElsewhere(failedLinks + failedTags);
    setTotals({
      locations: current.items.filter(
        (i) => i.operation.entity === "household_location" && i.state !== "synced",
      ).length,
      photos: myPhotos,
      tagLinks: links.filter((l) => l.status === "pending" && mine(l.owner)).length,
      offlineTags: numbered.filter(
        (t) => t.sync !== "registered" && t.stage !== "prepared" && mine(t.owner),
      ).length,
    });
    setRuns(
      storedRuns
        .slice(-2)
        .reverse()
        .map((run) => summariseRun(run, current.items)),
    );
    const acks = current.items
      .map((i) => i.cloudAckReceivedAt)
      .filter((t): t is string => Boolean(t))
      .sort();
    setLastSuccessAt(acks[acks.length - 1] ?? null);
    return current;
  }, []);

  const inFlight = useRef<{
    promise: Promise<OutboxSnapshot>;
    again: boolean;
    /** The pass asked for during this sync should skip retry waits. */
    retryNow: boolean;
  } | null>(null);
  /** Set when the phone comes back online: the next sync refreshes the register at once. */
  const reconnected = useRef(false);

  const runSync = useCallback(async (retryNow: boolean): Promise<void> => {
    const identity = optionsRef.current;
    const forScope = scopeRef.current;
    const generation = currentGeneration();
    const signedIn = Boolean(identity.scope);
    const accessToken = (await identity.getToken?.(identity.baseUrl)) ?? null;

    /*
      Tags numbered offline go FIRST. They hang on no record (a link to an
      animal is a separate step, sent after the records below), and a scan of
      such a tag queued with it is identified when it lands — so the tag must
      already be registered by then, or a collar numbered and tapped in the
      same field visit is reported as "not registered".
    */
    const numbered = identity.profileId
      ? await drainOfflineTags({
          baseUrl: identity.baseUrl,
          role: identity.role,
          accessToken,
          profileId: identity.profileId,
        })
      : 0;
    if (!isCurrentGeneration(generation)) return;
    /*
      Open lists re-read once these land, as they do for records. Tag storage
      read the register when the phone came back online, BEFORE this send, and
      went on listing the tag as "waiting to sync" after the server had it.
    */
    if (numbered > 0) setRevision((n) => n + 1);

    const sync: { attempt: ReturnType<typeof beginAttempt> } = { attempt: null };
    let result: Awaited<ReturnType<typeof drain>>;
    try {
      result = await drain({
        scope: forScope,
        baseUrl: identity.baseUrl,
        role: identity.role,
        accessToken,
        requireCredential: signedIn,
        profileId: identity.profileId,
        retryNow,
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

    const after = await snapshot(forScope);
    await updateRuns(forScope, after.items, result.attempted > 0 && !result.offline);
    const current = isCurrentGeneration(generation);
    if (result.applied + result.duplicate > 0 && current) setRevision((n) => n + 1);

    // Reporting follows persisted sync results and never delays the record queue.
    if (current && signedIn && accessToken && !result.offline) {
      void sendSyncLogs(forScope, identity.role, accessToken).catch(() => undefined);
      /*
        Keep the whole register on the phone for offline use. Forced when
        this sync landed records, so what this phone registered offline comes
        back as the server's copy straight away; otherwise every few minutes.
      */
      const force = result.applied + result.duplicate > 0 || reconnected.current;
      reconnected.current = false;
      void refreshOfflineRegister(
        forScope,
        { baseUrl: identity.baseUrl, role: identity.role, accessToken },
        { force },
      ).then((refreshed) => {
        if (refreshed.kind === "refreshed" && isCurrentGeneration(generation)) {
          setRegister(refreshed.status);
        }
      });
    }

    /*
      Photographs, tags, tag links, Tag storage and timings go after the
      records they hang on — and only if the same person is still signed in.
      A sync that started for one officer must not send or fetch anything
      more with that officer's token once somebody else has signed in.
    */
    if (!isCurrentGeneration(generation)) return;
    const applied = await appliedEntityIds(forScope);
    /*
      Sync now, or the server just took records: photographs and tag links
      waiting out a retry time after a lost connection go now too. They still
      go AFTER the records above, which they need the server ids of.
    */
    const reachable = retryNow || result.applied + result.duplicate > 0;
    const photos = await drainPhotos({
      baseUrl: identity.baseUrl,
      role: identity.role,
      accessToken,
      profileId: identity.profileId,
      resolvePetId: (clientOperationId) => applied.get(clientOperationId),
      retryNow: reachable,
    });
    if (photos.uploaded > 0 && isCurrentGeneration(generation)) setRevision((n) => n + 1);

    if (!isCurrentGeneration(generation)) return;
    const pendingLinks = async () =>
      (await tagLinks()).filter((link) => link.status === "pending").length;
    const linksBefore = await pendingLinks();
    const hadTagLinks = linksBefore > 0;
    await drainTagLinks({
      baseUrl: identity.baseUrl,
      role: identity.role,
      accessToken,
      profileId: identity.profileId,
      resolvePetId: (clientOperationId) => applied.get(clientOperationId),
      retryNow: reachable || photos.uploaded > 0,
    });

    if (!isCurrentGeneration(generation)) return;
    /*
      A link that left the queue changed Tag storage and the pet's page. Only a
      change counts: a link still waiting for its retry time re-reads nothing.
    */
    if (hadTagLinks && (await pendingLinks()) < linksBefore && isCurrentGeneration(generation)) {
      setRevision((n) => n + 1);
    }
    void refreshStockQuietly(
      { baseUrl: identity.baseUrl, role: identity.role, accessToken },
      { force: hadTagLinks || numbered > 0 },
    );
    void drainPerformance({ baseUrl: identity.baseUrl, role: identity.role, accessToken }).catch(
      () => undefined,
    );
  }, []);

  const syncNow = useCallback(
    async (options: SyncNowOptions = {}): Promise<OutboxSnapshot> => {
      if (!onlineRef.current) return refresh();
      if (inFlight.current) {
        // Joins the sync under way; the extra pass it asks for skips waits if asked to.
        inFlight.current.again = true;
        if (options.retryNow) inFlight.current.retryNow = true;
        return inFlight.current.promise;
      }
      const entry = {
        promise: Promise.resolve(EMPTY),
        again: false,
        retryNow: options.retryNow === true,
      };
      entry.promise = (async () => {
        setSyncing(true);
        try {
          for (let pass = 0; pass < 3; pass++) {
            entry.again = false;
            const retryNow = entry.retryNow;
            entry.retryNow = false;
            await runSync(retryNow);
            if (!entry.again) break;
          }
        } catch {
          // The counts on screen are what is stored, whatever happened.
        } finally {
          inFlight.current = null;
          setSyncing(false);
        }
        return refresh();
      })();
      inFlight.current = entry;
      return entry.promise;
    },
    [refresh, runSync],
  );

  // Recount as soon as anything is queued, wherever it was queued from.
  useEffect(() => onQueued(() => void refresh()), [refresh]);

  // Initial load, and again whenever the account changes.
  useEffect(() => {
    void refresh();
  }, [refresh, scopeKey]);

  /*
    Every reading goes to the reconnect log BEFORE any sync it triggers, so a
    run's members and restoration time are recorded ahead of the first send.
  */
  const lastObservation = useRef<string | null>(null);
  useEffect(() => {
    const key = `${scopeKey}:${network.observation}`;
    if (lastObservation.current === key) return;
    lastObservation.current = key;
    const forScope = scopeRef.current;
    void (async () => {
      const current = await snapshot(forScope);
      await observe(forScope, network.observation, current.items);
      await refresh();
      if (network.observation === "reachable") {
        // Back online: the open lists re-read the register (records added elsewhere).
        reconnected.current = true;
        setRevision((n) => n + 1);
        // Retry times run up while the server could not be reached mean nothing now.
        void syncNow({ retryNow: true });
      }
    })();
  }, [network.observation, scopeKey, refresh, syncNow]);

  // Periodically while online.
  useEffect(() => {
    if (!online) return;
    const id = setInterval(() => void syncNow(), POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [online, syncNow]);

  // Field staff background the app constantly: sync on return to foreground.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && onlineRef.current) {
        setRevision((n) => n + 1);
        void syncNow();
      }
    });
    return () => subscription.remove();
  }, [syncNow]);

  const waitingElsewhere = totals.photos + totals.tagLinks + totals.offlineTags;
  const status: SyncStatusLabel = !online
    ? "offline"
    : syncing || snap.syncing > 0
      ? "syncing"
      : snap.needsAttention > 0 || failedElsewhere > 0
        ? "conflict"
        : snap.failed > 0
          ? "failed"
          : snap.pending > 0 || waitingElsewhere > 0
            ? "pending"
            : "online";

  return {
    status,
    online,
    syncing,
    snapshot: snap,
    photosWaiting,
    totals,
    runs,
    lastSuccessAt,
    register,
    revision,
    scope,
    syncNow,
    refresh,
  };
}

export const STATUS_TEXT: Record<SyncStatusLabel, string> = {
  online: "All synced",
  offline: "Offline — captures are saved on this device",
  pending: "Waiting to send",
  syncing: "Sending…",
  conflict: "Needs attention",
  failed: "Retrying",
};
