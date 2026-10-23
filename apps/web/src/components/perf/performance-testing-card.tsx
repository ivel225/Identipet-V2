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

const NONE = JSON.stringify({ label: "" } satisfies PerfSettings);

/**
 * Scan performance, as seen from Account: an optional test-run label.
 *
 * Every scan is timed automatically; nothing here switches that on or off.
 * A label only groups this browser's scans as one formal test run — "T-01",
 * "Bulua morning" — so the Reports page can show that run on its own. Clear
 * it when the run is over.
 *
 * Read with `useSyncExternalStore`: the label lives in localStorage, which
 * the server cannot see, so the server renders "no label" and the browser
 * resolves the real value on its first render.
 */
export function PerformanceTestingCard() {
  const id = useId();
  const stored = JSON.parse(
    useSyncExternalStore(subscribePerf, perfSettingsSnapshot, () => NONE),
  ) as PerfSettings;
  const queued = useSyncExternalStore(subscribePerf, queuedPerformanceCount, () => 0);

  /** What is being typed, until it is saved; null shows what is stored. */
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const label = draft ?? stored.label;
  const valid = PERFORMANCE_TEST_ID.test(label.trim());

  // Anything left from a scan made with no signal is sent on arrival here.
  useEffect(() => {
    void flushPerformance();
  }, []);

  function save(next: string) {
    const trimmed = next.trim();
    if (trimmed && !PERFORMANCE_TEST_ID.test(trimmed)) return;
    setPerfSettings({ label: trimmed });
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
        Scan performance
      </h2>
      <p className="text-text-muted mt-1 text-sm">
        Every scan is timed automatically, and the results are on the Reports page. Nothing about
        the pet, its owner or you is recorded. To group this browser&rsquo;s scans as one formal
        test run, give them a label; clear it when the run is over.
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <label htmlFor={`${id}-label`} className="text-sm font-medium">
            Test run label (optional)
          </label>
          <input
            id={`${id}-label`}
            value={label}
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
        <button
          type="button"
          onClick={() => save(label)}
          disabled={!valid}
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover min-h-11 rounded-lg px-4 text-sm font-medium disabled:opacity-50"
        >
          Use label
        </button>
        {stored.label ? (
          <button
            type="button"
            onClick={() => save("")}
            className="border-border-strong hover:bg-surface-sunken min-h-11 rounded-lg border px-4 text-sm font-medium"
          >
            Clear label
          </button>
        ) : null}
      </div>
      <p id={`${id}-hint`} className="text-text-subtle mt-2 text-xs">
        Letters, numbers, spaces, dots, dashes and underscores; up to 40.
      </p>

      <p className="mt-3 text-sm" role="status" data-testid="performance-state">
        {stored.label ? (
          <>
            Scans here are labelled <strong>{stored.label}</strong>.
          </>
        ) : (
          <>Scans here are measured without a label.</>
        )}
        {saved ? " Saved." : ""}
        {queued > 0 ? ` ${queued} waiting to be sent.` : ""}
      </p>
    </section>
  );
}
