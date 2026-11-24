import AsyncStorage from "@react-native-async-storage/async-storage";
import { randomUUID } from "expo-crypto";
import { SYNC_LOG_ENTITIES } from "@identipet/domain";
import type { Observation } from "./network-observation";
import { currentProcessId, monoNow, type MonoStamp } from "./clock";
import type { QueueItem } from "./outbox";
import { scopeId, type StaffScope } from "./scope";
import { serialise } from "./serial";
import { vaultRead, vaultWrite } from "./vault";

/**
 * Reconnect runs: how long field work takes to reach the register.
 *
 *     reconnect_sync_delay_ms = last_required_cloud_ack_received_at - network_restored_at
 *
 * Both ends are on the phone. The database's own persistence times are kept on
 * each receipt as independent evidence, and are never subtracted from a phone
 * time — the two clocks are not the same clock.
 *
 * ## When a run starts
 *
 * At a CONFIRMED offline-to-reachable transition: the phone saw itself offline
 * (no network, or a network the OS reports has no internet — a captive portal
 * or a hall's Wi-Fi with no upstream) and then saw internet reachability
 * confirmed. A network whose reachability is not yet known is a candidate, not
 * a restoration. Backend health and a successful sign-in are NOT the start:
 * a server outage, a credential wait or a rate limit after the network came
 * back is part of the delay, and `backendReadyAt` records when the server first
 * answered so that part is visible.
 *
 * The run's members are captured then, with the restoration time, in one
 * write: every owner, pet and scan-log operation for this account and
 * deployment not yet Synced — including work waiting on its household and work
 * already sent but awaiting its receipt. Work created later is counted as
 * `lateAdded` and never moves this run's finish.
 *
 * ## When a run ends
 *
 * Complete when every member has a stored receipt; the delay is then measured
 * to the latest `cloudAckReceivedAt`. A connection lost meanwhile is recorded
 * as an interruption and the ORIGINAL restoration stays the start. A run whose
 * remaining members all need a person (rejected, or discarded) is closed
 * incomplete with the reasons, never reported as a success.
 *
 * ## Quality of a sample
 *
 *   * measured  — both ends in one app process: monotonic elapsed time.
 *   * estimated — the app restarted in between (UTC difference used), the UTC
 *                 clock moved against the monotonic one (monotonic used), or the
 *                 restoration happened while the app was not watching.
 *   * unavailable — the restoration time is unknown (a cold start already
 *                 online with no record of being offline), or the clocks
 *                 disagree beyond use. Never clamped to zero.
 */

export { classify, type Observation } from "./network-observation";

export type RunStatus = "open" | "complete" | "nothing_to_sync" | "incomplete";
export type Quality = "measured" | "estimated" | "unavailable";

export interface SyncRun {
  runId: string;
  createdAt: string;
  networkRestoredAt: string | null;
  restoredMono: MonoStamp | null;
  restoration: "observed" | "not_observed" | "unknown";
  /** First time the server answered anything after restoration. */
  backendReadyAt: string | null;
  members: string[];
  lateAdded: string[];
  syncStartedAt: string | null;
  lastAckAt: string | null;
  lastAckMono: MonoStamp | null;
  syncFinishedAt: string | null;
  status: RunStatus;
  reasons: string[];
  interruptions: { lostAt: string; restoredAt: string | null }[];
  delayMs: number | null;
  quality: Quality | null;
  qualityReason: string | null;
  /** Counts frozen before a completed entry can be cleared or corrected. */
  closedCounts?: { confirmed: number; attempts: number | null };
}

/** The kinds the headline metric covers. Locations, photos and tags are reported beside it. */
export const MEASURED_ENTITIES = new Set<string>(SYNC_LOG_ENTITIES);

const NAME = "runs.v1";
const MAX_CLOSED = 30;
const CLOCK_TOLERANCE_MS = 2_000;

// ---------------------------------------------------------------------------
// Device connectivity memory (no identities: a state and a time)
// ---------------------------------------------------------------------------

const CONNECTIVITY_KEY = "identipet.connectivity.v1";

interface ConnectivityMemory {
  state: "offline" | "reachable";
  at: string;
  processId: string;
}

async function readMemory(): Promise<ConnectivityMemory | null> {
  try {
    const raw = await AsyncStorage.getItem(CONNECTIVITY_KEY);
    return raw ? (JSON.parse(raw) as ConnectivityMemory) : null;
  } catch {
    return null;
  }
}

async function writeMemory(memory: ConnectivityMemory): Promise<void> {
  try {
    await AsyncStorage.setItem(CONNECTIVITY_KEY, JSON.stringify(memory));
  } catch {
    // Next observation tries again.
  }
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

const lanes = new Map<string, ReturnType<typeof serialise<SyncRun>>>();

function lane(scope: StaffScope) {
  const id = scopeId(scope);
  let mutate = lanes.get(id);
  if (!mutate) {
    mutate = serialise<SyncRun>(
      async () => {
        const read = await vaultRead<SyncRun[]>(scope, NAME);
        return read.kind === "ok" && Array.isArray(read.value) ? read.value : [];
      },
      (runs) => vaultWrite(scope, NAME, trim(runs)),
    );
    lanes.set(id, mutate);
  }
  return mutate;
}

function trim(runs: SyncRun[]): SyncRun[] {
  const open = runs.filter((r) => r.status === "open");
  const closed = runs.filter((r) => r.status !== "open").slice(-MAX_CLOSED);
  return [...closed, ...open].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function listRuns(scope: StaffScope): Promise<SyncRun[]> {
  const read = await vaultRead<SyncRun[]>(scope, NAME);
  return read.kind === "ok" && Array.isArray(read.value) ? read.value : [];
}

/** Operation ids an open run still measures; tidying the queue must keep them. */
export async function idsInOpenRuns(scope: StaffScope): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const run of await listRuns(scope)) {
    if (run.status === "open") for (const id of run.members) ids.add(id);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Observations
// ---------------------------------------------------------------------------

function unsyncedMembers(items: QueueItem[]): string[] {
  return items
    .filter((i) => MEASURED_ENTITIES.has(i.operation.entity) && i.state !== "synced")
    .map((i) => i.operation.clientOperationId);
}

function newRun(
  items: QueueItem[],
  restoredAt: string | null,
  restoredMono: MonoStamp | null,
  restoration: SyncRun["restoration"],
): SyncRun {
  const members = unsyncedMembers(items);
  const now = new Date().toISOString();
  return {
    runId: randomUUID(),
    createdAt: now,
    networkRestoredAt: restoredAt,
    restoredMono,
    restoration,
    backendReadyAt: null,
    members,
    lateAdded: [],
    syncStartedAt: null,
    lastAckAt: null,
    lastAckMono: null,
    syncFinishedAt: members.length === 0 ? now : null,
    status: members.length === 0 ? "nothing_to_sync" : "open",
    reasons: [],
    interruptions: [],
    delayMs: null,
    quality: null,
    qualityReason: restoration === "unknown" ? "restoration_not_observed" : null,
  };
}

let lastSeen: Observation | null = null;

/** Tests start each case with no observation history in this "process". */
export function resetObservationsForTests(): void {
  lastSeen = null;
}

/**
 * Feed every connectivity reading here. Returns the run opened, if any.
 *
 * `items` is this scope's queue as it stands at this moment, so the snapshot
 * of members and the restoration time are written together.
 */
export async function observe(
  scope: StaffScope,
  observation: Observation,
  items: QueueItem[],
): Promise<SyncRun | null> {
  /*
    Only definite readings count as "what the phone last saw". A first
    placeholder ("unknown") or a connection whose internet is not yet confirmed
    ("candidate") says nothing about whether the phone was offline before, so
    they must not stand in for it: counting them made a cold start that came
    up online open no run at all (found on a real phone), and made
    offline → candidate → reachable depend on the memory below.
  */
  if (observation === "unknown" || observation === "candidate") return null;
  const previous = lastSeen;
  lastSeen = observation;
  const nowIso = new Date().toISOString();

  if (observation === "offline") {
    await writeMemory({ state: "offline", at: nowIso, processId: currentProcessId() });
    await lane(scope)((runs) => {
      for (const run of runs) {
        if (run.status !== "open") continue;
        const last = run.interruptions[run.interruptions.length - 1];
        if (!last || last.restoredAt !== null)
          run.interruptions.push({ lostAt: nowIso, restoredAt: null });
      }
    });
    return null;
  }
  if (observation !== "reachable") return null;
  if (previous === "reachable") return null;

  const memory = await readMemory();
  await writeMemory({ state: "reachable", at: nowIso, processId: currentProcessId() });

  /*
    Which kind of restoration this is:
      * observed — this process saw "offline" and now sees "reachable".
      * not_observed — first reading of this process, and the phone last
        recorded itself offline: it came back while the app was not watching.
      * unknown — first reading, and nothing says it was ever offline.
  */
  const restoration: SyncRun["restoration"] =
    previous === "offline" ? "observed" : memory?.state === "offline" ? "not_observed" : "unknown";

  let opened: SyncRun | null = null;
  await lane(scope)((runs) => {
    const open = runs.find((r) => r.status === "open");
    if (open) {
      // A flap: the original restoration stays the start.
      const last = open.interruptions[open.interruptions.length - 1];
      if (last && last.restoredAt === null) last.restoredAt = nowIso;
      return;
    }
    opened =
      restoration === "unknown"
        ? newRun(items, null, null, "unknown")
        : newRun(items, nowIso, monoNow(), restoration);
    runs.push(opened);
  });
  return opened;
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

/**
 * Bring every open run up to date with the queue. Call after each drain and
 * after a capture. `backendAnswered` is true when the last drain got any HTTP
 * answer from the server.
 */
export async function update(
  scope: StaffScope,
  items: QueueItem[],
  backendAnswered = false,
): Promise<SyncRun[]> {
  const byId = new Map(items.map((i) => [i.operation.clientOperationId, i]));
  const nowIso = new Date().toISOString();
  return lane(scope)((runs) => {
    for (const run of runs) {
      if (run.status !== "open") continue;
      if (backendAnswered && !run.backendReadyAt) run.backendReadyAt = nowIso;
      progress(run, byId, items);
    }
    return runs.map((r) => ({ ...r }));
  });
}

export function progress(run: SyncRun, byId: Map<string, QueueItem>, items: QueueItem[]): void {
  const members = run.members.map((id) => byId.get(id));
  const memberSet = new Set(run.members);

  run.lateAdded = items
    .filter(
      (i) =>
        MEASURED_ENTITIES.has(i.operation.entity) &&
        !memberSet.has(i.operation.clientOperationId) &&
        (i.queuedAt ?? "") > run.createdAt,
    )
    .map((i) => i.operation.clientOperationId);

  // The first non-empty dispatch for a member after restoration.
  const starts = members
    .flatMap((m) => m?.attemptLog ?? [])
    .map((a) => a.startedAt)
    .filter((t) => !run.networkRestoredAt || t >= run.networkRestoredAt)
    .sort();
  if (!run.syncStartedAt && starts.length > 0) run.syncStartedAt = starts[0]!;

  const reasons: string[] = [];
  const discarded = members.filter((m) => m === undefined).length;
  if (discarded > 0) reasons.push(`${discarded} discarded before it was sent`);
  const attention = members.filter((m) => m && m.state === "failed" && m.needsAttention);
  if (attention.length > 0) reasons.push(`${attention.length} need attention`);
  const outstanding = members.filter((m) => m && m.state !== "synced" && !m.needsAttention);
  if (outstanding.length > 0) reasons.push(`${outstanding.length} awaiting a receipt`);
  run.reasons = reasons;

  const confirmed = members.filter((m): m is QueueItem =>
    Boolean(m && m.state === "synced" && m.cloudAckReceivedAt),
  );

  if (confirmed.length === run.members.length && run.members.length > 0) {
    const last = confirmed.reduce((a, b) =>
      (a.cloudAckReceivedAt ?? "") >= (b.cloudAckReceivedAt ?? "") ? a : b,
    );
    run.lastAckAt = last.cloudAckReceivedAt ?? null;
    run.lastAckMono = last.cloudAckMono ?? null;
    run.syncFinishedAt =
      confirmed
        .map((m) => m.reconciledAt ?? m.cloudAckReceivedAt ?? "")
        .sort()
        .pop() ?? null;
    run.status = "complete";
    run.closedCounts = closedCounts(confirmed.length, members);
    run.reasons = [];
    Object.assign(run, measure(run));
    return;
  }

  if (outstanding.length === 0 && (discarded > 0 || attention.length > 0)) {
    // Nothing left that can finish by itself: closed, and never as a success.
    run.status = "incomplete";
    run.closedCounts = closedCounts(confirmed.length, members);
    run.delayMs = null;
    run.quality = "unavailable";
    run.qualityReason = "backlog_not_confirmed";
  }
}

function closedCounts(confirmed: number, members: (QueueItem | undefined)[]) {
  return {
    confirmed,
    attempts: members.every((member) => member !== undefined)
      ? members.reduce((sum, member) => sum + (member?.attempts ?? 0), 0)
      : null,
  };
}

export function measure(
  run: Pick<
    SyncRun,
    "networkRestoredAt" | "restoredMono" | "lastAckAt" | "lastAckMono" | "restoration"
  >,
): Pick<SyncRun, "delayMs" | "quality" | "qualityReason"> {
  if (!run.networkRestoredAt || run.restoration === "unknown") {
    return { delayMs: null, quality: "unavailable", qualityReason: "restoration_not_observed" };
  }
  if (!run.lastAckAt) {
    return { delayMs: null, quality: "unavailable", qualityReason: "no_receipt_time" };
  }
  const utcMs = Date.parse(run.lastAckAt) - Date.parse(run.networkRestoredAt);
  const sameProcess =
    run.restoredMono && run.lastAckMono && run.restoredMono.processId === run.lastAckMono.processId;

  if (sameProcess) {
    const monoMs = run.lastAckMono!.at - run.restoredMono!.at;
    if (monoMs < 0)
      return { delayMs: null, quality: "unavailable", qualityReason: "clock_inconsistent" };
    const delayMs = Math.round(monoMs);
    if (Math.abs(utcMs - monoMs) > CLOCK_TOLERANCE_MS) {
      return { delayMs, quality: "estimated", qualityReason: "clock_changed" };
    }
    if (run.restoration === "not_observed") {
      return { delayMs, quality: "estimated", qualityReason: "restored_while_not_observed" };
    }
    return { delayMs, quality: "measured", qualityReason: null };
  }
  if (!Number.isFinite(utcMs) || utcMs < 0) {
    return { delayMs: null, quality: "unavailable", qualityReason: "clock_inconsistent" };
  }
  return { delayMs: utcMs, quality: "estimated", qualityReason: "app_restarted" };
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

export interface RunSummary {
  runId: string;
  status: RunStatus;
  backlog: number;
  confirmed: number;
  unresolved: number;
  attempts: number;
  lateAdded: number;
  interruptions: number;
  networkRestoredAt: string | null;
  backendReadyAt: string | null;
  syncStartedAt: string | null;
  lastAckAt: string | null;
  syncFinishedAt: string | null;
  delaySeconds: number | null;
  quality: Quality | null;
  qualityReason: string | null;
  reasons: string[];
  /** Measured beside the headline: these queues' work still waiting. */
  alsoWaiting?: { locations: number; photos: number; tags: number };
}

/** Run ids and counts only: no operation ids, names, payloads or locations. */
export function summarise(run: SyncRun, items: QueueItem[]): RunSummary {
  const byId = new Map(items.map((i) => [i.operation.clientOperationId, i]));
  const members = run.members.map((id) => byId.get(id));
  const confirmed = members.filter((m) => m?.state === "synced" && m.cloudAckReceivedAt).length;
  return {
    runId: run.runId,
    status: run.status,
    backlog: run.members.length,
    confirmed,
    unresolved: run.members.length - confirmed,
    attempts: members.reduce((sum, m) => sum + (m?.attempts ?? 0), 0),
    lateAdded: run.lateAdded.length,
    interruptions: run.interruptions.length,
    networkRestoredAt: run.networkRestoredAt,
    backendReadyAt: run.backendReadyAt,
    syncStartedAt: run.syncStartedAt,
    lastAckAt: run.lastAckAt,
    syncFinishedAt: run.syncFinishedAt,
    delaySeconds: run.delayMs === null ? null : run.delayMs / 1000,
    quality: run.quality,
    qualityReason: run.qualityReason,
    reasons: run.reasons,
  };
}

/** "18 seconds", "1.5 seconds", or the reason it could not be measured. */
export function describeDelay(
  summary: Pick<RunSummary, "status" | "delaySeconds" | "quality" | "qualityReason">,
): string {
  if (summary.status === "nothing_to_sync") return "Nothing to sync";
  if (summary.delaySeconds === null) {
    if (summary.status === "open") return "In progress";
    return `Not measured (${(summary.qualityReason ?? "unknown").replace(/_/g, " ")})`;
  }
  const s = summary.delaySeconds;
  const text = Number.isInteger(s) ? `${s}` : s.toFixed(1);
  const unit = s === 1 ? "second" : "seconds";
  return summary.quality === "estimated"
    ? `${text} ${unit} (estimated: ${(summary.qualityReason ?? "").replace(/_/g, " ")})`
    : `${text} ${unit}`;
}
