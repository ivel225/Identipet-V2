import {
  PERFORMANCE_PATH,
  PERFORMANCE_TEST_ID,
  PerformanceAttempt,
  type PerformanceAttemptRecord,
  type PerformanceOperation,
  type PerformanceStatus,
} from "@identipet/domain";

/**
 * Performance testing in the browser.
 *
 * Off unless somebody switches it on, with a test ID, under Account. While on,
 * the scan page times each scan (see `PerformanceAttempt` for what is measured
 * and why the two durations are never added), the pet page closes the attempt
 * once the record is on screen, and the result is sent to
 * `/api/performance` — queued in this browser first, so an attempt made with
 * no signal is sent when there is some rather than lost.
 *
 * The queue holds timings only; there is nothing personal in it to leak.
 */

const SETTINGS_KEY = "identipet.perf.settings.v1";
const QUEUE_KEY = "identipet.perf.queue.v1";
const BATCH = 50;

export interface PerfSettings {
  enabled: boolean;
  testId: string;
}

const OFF: PerfSettings = { enabled: false, testId: "" };

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: testing quietly stays off rather than breaking the page.
  }
}

export function getPerfSettings(): PerfSettings {
  if (typeof window === "undefined") return OFF;
  const stored = read<PerfSettings>(SETTINGS_KEY, OFF);
  return {
    enabled: Boolean(stored.enabled) && PERFORMANCE_TEST_ID.test(stored.testId ?? ""),
    testId: stored.testId ?? "",
  };
}

export function setPerfSettings(settings: PerfSettings): void {
  write(SETTINGS_KEY, settings);
  notify();
}

/*
  For `useSyncExternalStore`: the settings and the queue live in storage the
  server cannot see, so a component reads them through this rather than
  copying them into state in an effect.
*/
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribePerf(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The settings as one comparable string — a stable snapshot. */
export function perfSettingsSnapshot(): string {
  const settings = getPerfSettings();
  return JSON.stringify(settings);
}

/** A new attempt, if testing is on; otherwise null and nothing is measured. */
export function beginAttempt(operation: PerformanceOperation): PerformanceAttempt | null {
  const settings = getPerfSettings();
  if (!settings.enabled) return null;
  return new PerformanceAttempt(settings.testId, "web", operation, crypto.randomUUID(), {
    monotonic: () => performance.now(),
    wall: () => Date.now(),
  });
}

/*
  An attempt that leaves the scan page for the pet's page. Module state, not
  storage: a client-side navigation keeps this module alive, and a full reload
  is not the same attempt any more.

  While it is on its way, the browser's resource timing is watched for the
  page's data request (the RSC fetch for /pets/<id>), so the RECORD span is the
  request itself — sent to body fully received, on the same clock as
  everything else — and not the request plus React's rendering of it.

  If the page never shows the pet (an error, a 404, a cancelled navigation),
  the attempt is recorded as not displayed after HANDOVER_LIMIT_MS rather than
  left to be finished later by an unrelated visit to that pet.
*/
const HANDOVER_LIMIT_MS = 30_000;

interface HandedOver {
  petId: string;
  attempt: PerformanceAttempt;
  request: { start: number; end: number } | null;
  observer: PerformanceObserver | null;
  timer: number;
}

let handedOver: HandedOver | null = null;

function release(entry: HandedOver): void {
  entry.observer?.disconnect();
  window.clearTimeout(entry.timer);
}

export function handOver(petId: string, attempt: PerformanceAttempt): void {
  if (handedOver) {
    release(handedOver);
    if (handedOver.attempt !== attempt) complete(handedOver.attempt, "abandoned");
  }

  const entry: HandedOver = {
    petId,
    attempt,
    request: null,
    observer: null,
    timer: window.setTimeout(() => {
      if (handedOver !== entry) return;
      release(entry);
      handedOver = null;
      complete(attempt, "failed_error", "not_displayed");
    }, HANDOVER_LIMIT_MS),
  };

  const since = attempt.recordStartedAt ?? 0;
  if (typeof PerformanceObserver !== "undefined") {
    try {
      entry.observer = new PerformanceObserver((list) => {
        for (const timing of list.getEntries() as PerformanceResourceTiming[]) {
          if (entry.request) return;
          if (timing.startTime + 1 < since) continue;
          if (!new URL(timing.name, window.location.href).pathname.endsWith(`/pets/${petId}`)) {
            continue;
          }
          entry.request = { start: timing.startTime, end: timing.responseEnd };
        }
      });
      entry.observer.observe({ type: "resource", buffered: true });
    } catch {
      entry.observer = null;
    }
  }

  handedOver = entry;
}

/** How long a request that streams on past the display is waited for. */
const REQUEST_WAIT_MS = 10_000;

/**
 * The attempt waiting for this pet's page, if any, and the page's data
 * request as the browser timed it. Taken once.
 *
 * The request is a promise because a streamed page can be on screen before
 * its response has finished arriving: the display ends the RESPONSE, but the
 * RETRIEVAL ends when the body was fully received, and that entry may land
 * afterwards. It resolves with the timing when it arrives, or null if no
 * request turns up (the page came from cache) within REQUEST_WAIT_MS.
 */
export function takeOver(petId: string): {
  attempt: PerformanceAttempt;
  request: Promise<{ start: number; end: number } | null>;
} | null {
  if (!handedOver || handedOver.petId !== petId) return null;
  const entry = handedOver;
  handedOver = null;
  window.clearTimeout(entry.timer);

  const since = entry.attempt.recordStartedAt ?? 0;
  const matches = (timing: PerformanceResourceTiming) =>
    timing.startTime + 1 >= since &&
    new URL(timing.name, window.location.href).pathname.endsWith(`/pets/${petId}`);

  // Anything the observer has not delivered yet is still in its buffer.
  for (const record of entry.observer?.takeRecords() ?? []) {
    const timing = record as PerformanceResourceTiming;
    if (!entry.request && matches(timing)) {
      entry.request = { start: timing.startTime, end: timing.responseEnd };
    }
  }

  const request = new Promise<{ start: number; end: number } | null>((resolve) => {
    if (entry.request || !entry.observer) {
      entry.observer?.disconnect();
      resolve(entry.request);
      return;
    }
    const observer = entry.observer;
    /*
      The observer's own callback fills `entry.request` when the entry is
      delivered; this checks for it, and drains anything still buffered. The
      times come from the entry itself, so checking every 100 ms delays only
      when the attempt is recorded, never what it records.
    */
    const poll = window.setInterval(() => {
      for (const record of observer.takeRecords()) {
        const timing = record as PerformanceResourceTiming;
        if (!entry.request && matches(timing)) {
          entry.request = { start: timing.startTime, end: timing.responseEnd };
        }
      }
      if (entry.request) {
        window.clearInterval(poll);
        window.clearTimeout(giveUp);
        observer.disconnect();
        resolve(entry.request);
      }
    }, 100);
    const giveUp = window.setTimeout(() => {
      window.clearInterval(poll);
      observer.disconnect();
      resolve(entry.request);
    }, REQUEST_WAIT_MS);
  });

  return { attempt: entry.attempt, request };
}

/** After the browser has painted the current frame: two animation frames. */
export function afterPaint(callback: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(callback));
}

/** Close an attempt and send it. */
export function complete(
  attempt: PerformanceAttempt | null,
  status: PerformanceStatus,
  errorCode: string | null = null,
  endedAt?: number,
): void {
  if (!attempt) return;
  const finished = attempt.finish(status, errorCode, endedAt);
  if (!finished) return;
  write(QUEUE_KEY, [...read<PerformanceAttemptRecord[]>(QUEUE_KEY, []), finished]);
  notify();
  void flushPerformance();
}

let flushing = false;

/** Send what is queued. Kept on a network failure; dropped if the server refuses the shape. */
export async function flushPerformance(): Promise<void> {
  if (flushing || typeof window === "undefined") return;
  flushing = true;
  try {
    for (;;) {
      const queue = read<PerformanceAttemptRecord[]>(QUEUE_KEY, []);
      if (queue.length === 0) return;
      const batch = queue.slice(0, BATCH);
      let response: Response;
      try {
        response = await fetch(PERFORMANCE_PATH, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ attempts: batch }),
          credentials: "same-origin",
        });
      } catch {
        return; // No signal: try again later.
      }
      if (response.status === 401 || response.status >= 500) return; // Try again later.
      // Sent (200), or refused for its shape (400) — either way, not sent again.
      const sent = new Set(batch.map((a) => a.attemptId));
      write(
        QUEUE_KEY,
        read<PerformanceAttemptRecord[]>(QUEUE_KEY, []).filter((a) => !sent.has(a.attemptId)),
      );
      notify();
    }
  } finally {
    flushing = false;
  }
}

/** How many attempts are waiting to be sent. */
export function queuedPerformanceCount(): number {
  if (typeof window === "undefined") return 0;
  return read<PerformanceAttemptRecord[]>(QUEUE_KEY, []).length;
}

// A queue left by a scan made with no signal goes as soon as there is some.
if (typeof window !== "undefined") {
  window.addEventListener("online", () => void flushPerformance());
}
