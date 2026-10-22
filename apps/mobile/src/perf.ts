import AsyncStorage from "@react-native-async-storage/async-storage";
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
 * Performance testing on the phone — the console's, with the same rules.
 *
 * Off unless switched on in Settings, with a test ID. While on, the Scan
 * screen times each scan: the attempt starts when the collar is read (or a
 * typed code is looked up), the LOOKUP request is one retrieval span, the pet
 * RECORD request is another, and the response ends once the pet's record (or
 * the scan's answer) has been laid out on screen. See `PerformanceAttempt`.
 *
 * Finished attempts are queued on the phone and sent with the outbox, so a
 * scan made in a dead spot is reported when there is signal, failures
 * included. The queue holds timings only — no pet, owner or tag.
 */

const SETTINGS_KEY = "identipet.perf.settings.v1";
const QUEUE_KEY = "identipet.perf.queue.v1";
const BATCH = 50;

export interface PerfSettings {
  enabled: boolean;
  testId: string;
}

let settings: PerfSettings = { enabled: false, testId: "" };

/** Read the switch from storage. Called once at start-up. */
export async function loadPerfSettings(): Promise<PerfSettings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    const stored = raw ? (JSON.parse(raw) as Partial<PerfSettings>) : {};
    const testId = typeof stored.testId === "string" ? stored.testId : "";
    settings = { enabled: Boolean(stored.enabled) && PERFORMANCE_TEST_ID.test(testId), testId };
  } catch {
    settings = { enabled: false, testId: "" };
  }
  return settings;
}

export function perfSettings(): PerfSettings {
  return settings;
}

export async function savePerfSettings(next: PerfSettings): Promise<void> {
  const testId = next.testId.trim();
  settings = { enabled: next.enabled && PERFORMANCE_TEST_ID.test(testId), testId };
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/** A new attempt, if testing is on; otherwise null and nothing is measured. */
export function beginAttempt(operation: PerformanceOperation): PerformanceAttempt | null {
  if (!settings.enabled) return null;
  return new PerformanceAttempt(settings.testId, "android", operation, randomUUID(), {
    monotonic: () => performance.now(),
    wall: () => Date.now(),
  });
}

/** The lookup span as a request timing hook. */
export function lookupTiming(attempt: PerformanceAttempt | null): RequestTiming | undefined {
  return attempt
    ? { start: () => attempt.startLookup(), end: () => attempt.endLookup() }
    : undefined;
}

/** The record span as a request timing hook. */
export function recordTiming(attempt: PerformanceAttempt | null): RequestTiming | undefined {
  return attempt
    ? { start: () => attempt.startRecord(), end: () => attempt.endRecord() }
    : undefined;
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
  const finished = attempt.finish(status, errorCode);
  if (!finished) return;
  void mutate((items) => {
    items.push(finished);
  });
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
    try {
      const response = await fetch(`${identity.baseUrl.replace(/\/$/, "")}${PERFORMANCE_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...identityHeaders(identity) },
        body: JSON.stringify({ attempts: batch }),
      });
      status = response.status;
    } catch {
      return;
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
