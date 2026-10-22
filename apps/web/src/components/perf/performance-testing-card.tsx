"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { PERFORMANCE_TEST_ID } from "@identipet/domain";
import {
  flushPerformance,
  perfSettingsSnapshot,
  queuedPerformanceCount,
  setPerfSettings,
  subscribePerf,
  type PerfSettings,
} from "@/lib/perf/client";

const OFF = JSON.stringify({ enabled: false, testId: "" } satisfies PerfSettings);

/**
 * The switch for performance testing in this browser.
 *
 * While it is on, every scan made here is timed and sent, under the test ID
 * typed below. It is per browser, like the phone's switch is per phone, so a
 * tester's laptop can be on while the office desk stays off.
 *
 * The stored settings are read with `useSyncExternalStore`: they live in
 * localStorage, which the server cannot see, so the server renders "off" and
 * the browser resolves the real value on its first render.
 */
export function PerformanceTestingCard() {
  const id = useId();
  const stored = JSON.parse(
    useSyncExternalStore(subscribePerf, perfSettingsSnapshot, () => OFF),
  ) as PerfSettings;
  const queued = useSyncExternalStore(subscribePerf, queuedPerformanceCount, () => 0);

  /** What is being typed, until it is saved; null shows what is stored. */
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const testId = draft ?? stored.testId;
  const validId = PERFORMANCE_TEST_ID.test(testId.trim());

  // Anything left from a scan made with no signal is sent on arrival here.
  useEffect(() => {
    void flushPerformance();
  }, []);

  function save(enabled: boolean) {
    const trimmed = testId.trim();
    if (enabled && !PERFORMANCE_TEST_ID.test(trimmed)) return;
    setPerfSettings({ enabled, testId: trimmed });
    setDraft(null);
    setSaved(true);
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      data-testid="performance-testing"
      className="border-border-base bg-surface-raised shadow-resting mt-3 rounded-md border p-4 sm:p-5"
    >
      <h2 id={`${id}-title`} className="text-sm font-semibold">
        Performance testing
      </h2>
      <p className="text-text-muted mt-1 text-sm">
        While this is on, every scan made in this browser is timed — how long each request to the
        register takes, and how long until the pet&rsquo;s information is on screen — and recorded
        under the test ID below. Nothing about the pet or its owner is recorded.
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <label htmlFor={`${id}-test`} className="text-sm font-medium">
            Test ID
          </label>
          <input
            id={`${id}-test`}
            value={testId}
            onChange={(event) => {
              setDraft(event.target.value);
              setSaved(false);
            }}
            maxLength={40}
            placeholder="e.g. T-01"
            aria-describedby={`${id}-hint`}
            className="border-border-strong bg-surface-raised mt-1 min-h-11 w-full rounded-lg border px-3 py-2 text-sm"
          />
        </div>
        {stored.enabled ? (
          <button
            type="button"
            onClick={() => save(false)}
            className="border-border-strong hover:bg-surface-sunken min-h-11 rounded-lg border px-4 text-sm font-medium"
          >
            Turn off
          </button>
        ) : (
          <button
            type="button"
            onClick={() => save(true)}
            disabled={!validId}
            className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover min-h-11 rounded-lg px-4 text-sm font-medium disabled:opacity-50"
          >
            Turn on
          </button>
        )}
      </div>
      <p id={`${id}-hint`} className="text-text-subtle mt-2 text-xs">
        Letters, numbers, spaces, dots, dashes and underscores; up to 40.
      </p>

      <p className="mt-3 text-sm" role="status" data-testid="performance-state">
        {stored.enabled ? (
          <>
            <strong className="text-success">On</strong> — scans are recorded under{" "}
            <strong>{stored.testId}</strong>.
          </>
        ) : (
          <>
            <strong>Off</strong> — scans are not timed.
          </>
        )}
        {saved ? " Saved." : ""}
        {queued > 0 ? ` ${queued} waiting to be sent.` : ""}
      </p>
    </section>
  );
}
