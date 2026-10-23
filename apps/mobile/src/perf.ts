import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import Constants from "expo-constants";
import { randomUUID } from "expo-crypto";
import {
  PERFORMANCE_PATH,
  PERFORMANCE_TEST_ID,
  PerformanceAttempt,
  type PerformanceAttemptRecord,
  type PerformanceOperation,
  type PerformanceStatus,
} from "@identipet/domain";
import { identityHeaders, type RequestIdentity, type RequestTiming } from "./api";
import { serialise } from "./serial";

/**
 * Scan performance on the phone — the console's, with the same rules,
 * collected automatically on every scan (no switch).
 *
 * The Scan screen times each scan: the attempt starts when the collar is read
 * (or a typed code is looked up), the LOOKUP request is one retrieval span,
 * the pet RECORD request is another, and the response ends once the pet's
 * record (or the scan's answer) has been drawn. See `PerformanceAttempt`.
 * An attempt during which the app went to the background is marked
 * interrupted: kept and counted, but not timed in the overview.
 *
 * Finished attempts are queued on the phone and sent with the outbox, so a
 * scan made in a dead spot is reported when there is signal, failures
 * included. The queue holds timings only — no pet, owner, tag or person — and
 * is capped, so a phone offline for weeks keeps the newest results. Telemetry
 * never blocks a scan: every step here fails quietly.
 *
 * An optional LABEL (Settings) groups scans as one formal test run.
 */

const SETTINGS_KEY = "identipet.perf.label.v2";
const QUEUE_KEY = "identipet.perf.queue.v1";
const BATCH = 50;
const QUEUE_LIMIT = 500;
const APP_VERSION = `android ${Constants.expoConfig?.version ?? "unknown"}`;

export interface PerfSettings {
  /** The test-run label, or "" for none. */
  label: string;
}

let settings: PerfSettings = { label: "" };

/** Read the label from storage. Called once at start-up. */
export async function loadPerfSettings(): Promise<PerfSettings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    const stored = raw ? (JSON.parse(raw) as Partial<PerfSettings>) : {};
    const label = typeof stored.label === "string" ? stored.label : "";
    settings = { label: PERFORMANCE_TEST_ID.test(label) ? label : "" };
  } catch {
    settings = { label: "" };
  }
  return settings;
}

export function perfSettings(): PerfSettings {
  return settings;
}

/** Set or clear ("") the label. An unusable label is refused, not half-saved. */
export async function savePerfSettings(next: PerfSettings): Promise<void> {
  const label = next.label.trim();
  if (label && !PERFORMANCE_TEST_ID.test(label)) return;
  settings = { label };
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/** Attempts still open, so the app going to the background can mark them interrupted. */
const open = new Set<PerformanceAttempt>();

AppState.addEventListener?.("change", (state) => {
  if (state === "active") return;
  for (const attempt of open) attempt.markInterrupted();
});

/** A new attempt — always; every real scan is measured. */
export function beginAttempt(operation: PerformanceOperation): PerformanceAttempt | null {
  try {
    const attempt = new PerformanceAttempt(
      settings.label || null,
      "android",
      operation,
      randomUUID(),
      { monotonic: () => performance.now(), wall: () => Date.now() },
      APP_VERSION,
    );
    open.add(attempt);
    return attempt;
  } catch {
    return null;
  }
}

/** The lookup span as a request timing hook, with the server's split. */
export function lookupTiming(attempt: PerformanceAttempt | null): RequestTiming | undefined {
  return attempt
    ? {
        start: () => attempt.startLookup(),
        end: (split) => {
          attempt.endLookup();
          attempt.setServerSplit("lookup", split ?? null);
        },
      }
    : undefined;
}

/** The record span as a request timing hook, with the server's split. */
export function recordTiming(attempt: PerformanceAttempt | null): RequestTiming | undefined {
  return attempt
    ? {
        start: () => attempt.startRecord(),
        end: (split) => {
          attempt.endRecord();
          attempt.setServerSplit("record", split ?? null);
        },
      }
    : undefined;
}

/** A save's or a sync's request as a timing hook, with the server's split. */
export function writeTiming(attempt: PerformanceAttempt | null): RequestTiming | undefined {
  return attempt
    ? {
        start: () => attempt.startWrite(),
        end: (split) => {
          attempt.endWrite();
          attempt.setServerSplit("write", split ?? null);
        },
      }
    : undefined;
}

/**
 * Time a save made straight to the server: the request, and until its answer
 * has been drawn. `outcome` maps the save's result to how the attempt ended.
 */
export async function timeSave<T>(
  run: (timing: RequestTiming | undefined) => Promise<T>,
  outcome: (result: T) => { status: PerformanceStatus; errorCode: string | null },
): Promise<T> {
  const attempt = beginAttempt("save_record");
  let result: T;
  try {
    result = await run(writeTiming(attempt));
  } catch (error) {
    // A save that threw is still a save that was tried.
    complete(attempt, "failed_error", "save_error");
    throw error;
  }
  if (attempt) {
    const { status, errorCode } = outcome(result);
    afterPaint(() => complete(attempt, status, errorCode));
  }
  return result;
}

/** How a phone save's result ends its attempt. */
export function saveOutcome<T extends { kind: string }>(
  result: T,
): {
  status: PerformanceStatus;
  errorCode: string | null;
} {
  switch (result.kind) {
    case "saved":
    case "recorded":
      return { status: "success", errorCode: null };
    case "offline":
      return { status: "failed_offline", errorCode: null };
    case "invalid":
      return { status: "refused", errorCode: "invalid" };
    case "conflict":
      return { status: "refused", errorCode: "conflict" };
    default:
      return { status: "refused", errorCode: "refused" };
  }
}

/*
  An attempt on its way from the Scan screen to a pet's record. In memory
  only: an app restart is not the same attempt.

  If the record never shows (the screen is left, the app is backgrounded for
  good), the attempt is recorded as not displayed after HANDOVER_LIMIT_MS,
  rather than finished later by an unrelated visit to that pet.
*/
const HANDOVER_LIMIT_MS = 30_000;

let handedOver: {
  petId: string;
  attempt: PerformanceAttempt;
  timer: ReturnType<typeof setTimeout>;
} | null = null;

export function handOver(petId: string, attempt: PerformanceAttempt): void {
  if (handedOver) {
    clearTimeout(handedOver.timer);
    if (handedOver.attempt !== attempt) complete(handedOver.attempt, "abandoned");
  }
  const entry = {
    petId,
    attempt,
    timer: setTimeout(() => {
      if (handedOver !== entry) return;
      handedOver = null;
      complete(attempt, "failed_error", "not_displayed");
    }, HANDOVER_LIMIT_MS),
  };
  handedOver = entry;
}

/** The attempt waiting for this pet's record, without taking it. */
export function peekHandedOver(petId: string): PerformanceAttempt | null {
  return handedOver && handedOver.petId === petId ? handedOver.attempt : null;
}

/** Take the attempt waiting for this pet's record. Taken once. */
export function takeOver(petId: string): PerformanceAttempt | null {
  if (!handedOver || handedOver.petId !== petId) return null;
  const { attempt, timer } = handedOver;
  clearTimeout(timer);
  handedOver = null;
  return attempt;
}

async function readQueue(): Promise<PerformanceAttemptRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as PerformanceAttemptRecord[]) : [];
  } catch {
    return [];
  }
}

async function writeQueue(items: PerformanceAttemptRecord[]): Promise<void> {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(items));
}

const mutate = serialise(readQueue, writeQueue);

/** Close an attempt and queue it to be sent. */
export function complete(
  attempt: PerformanceAttempt | null,
  status: PerformanceStatus,
  errorCode: string | null = null,
): void {
  if (!attempt) return;
  open.delete(attempt);
  const finished = attempt.finish(status, errorCode);
  if (!finished) return;
  void mutate((items) => {
    items.push(finished);
    if (items.length > QUEUE_LIMIT) items.splice(0, items.length - QUEUE_LIMIT);
  }).catch(() => undefined);
}

/** How many attempts are waiting to be sent. */
export async function queuedPerformanceCount(): Promise<number> {
  return (await readQueue()).length;
}

/**
 * Send what is queued, a batch at a time. Kept on no signal or a server
 * error; dropped once sent, or if the server refuses its shape (it would be
 * refused again).
 */
export async function drainPerformance(identity: RequestIdentity): Promise<void> {
  for (;;) {
    const batch = (await readQueue()).slice(0, BATCH);
    if (batch.length === 0) return;

    let status: number;
    // Bounded: telemetry must never hold anything up for long.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(`${identity.baseUrl.replace(/\/$/, "")}${PERFORMANCE_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...identityHeaders(identity) },
        body: JSON.stringify({ attempts: batch }),
        signal: controller.signal,
      });
      status = response.status;
    } catch {
      return;
    } finally {
      clearTimeout(timeout);
    }
    if (status === 401 || status >= 500) return;

    const sent = new Set(batch.map((a) => a.attemptId));
    await mutate((items) => {
      const keep = items.filter((item) => !sent.has(item.attemptId));
      items.length = 0;
      items.push(...keep);
    });
  }
}

/** After the frame showing the latest render has been drawn: two animation frames. */
export function afterPaint(callback: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(callback));
}
