import { Card } from "@/components/ui/primitives";
import type { PerformanceTestSummary } from "@identipet/domain";

/**
 * Performance test results, on the Reports page.
 *
 * A summary per test ID — attempts, how many displayed the pet, and the median
 * of each measure — and a CSV per test (or of everything) with every attempt,
 * failures included, for analysis in a spreadsheet. The medians are a glance;
 * the CSV is the record.
 *
 * Retrieval and response times are shown side by side and never summed: the
 * retrievals happen inside the response.
 *
 * The table scrolls inside its own box on a phone. `contain: inline-size`
 * stops its minimum width reaching up through the page (`<main>` is a flex
 * item), and `relative` makes the box the containing block of the
 * screen-reader-only labels inside it, which are absolutely positioned — left
 * to the page, they sat past its right edge and the whole page scrolled
 * sideways.
 */

const ms = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)} ms`);

export function PerformanceResults({ tests }: { tests: PerformanceTestSummary[] }) {
  return (
    <section
      aria-labelledby="performance-results"
      className="mt-8 min-w-0"
      data-testid="performance-results"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="performance-results" className="text-base font-semibold">
            Performance test results
          </h2>
          <p className="text-text-muted mt-1 max-w-[65ch] text-sm">
            Scans timed while performance testing was on (switched on per browser or phone, under
            Account or Settings). <strong>Lookup</strong> and <strong>record</strong> are data
            retrieval times — one cloud request each, sent to fully received.{" "}
            <strong>Response</strong> is from the scan to the pet on screen, and already includes
            them.
          </p>
        </div>
        {tests.length > 0 ? (
          <a
            href="/api/performance/export"
            download
            className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 shrink-0 items-center rounded-lg px-4 text-sm font-medium"
          >
            Download all (CSV)
          </a>
        ) : null}
      </div>

      <Card>
        {tests.length === 0 ? (
          <p className="text-text-muted text-sm">
            No results yet. Turn on performance testing with a test ID, then scan tags as usual.
          </p>
        ) : (
          <div
            className="relative overflow-x-auto [contain:inline-size]"
            tabIndex={0}
            role="region"
            aria-label="Performance results by test ID"
          >
            <table className="w-full min-w-[40rem] text-sm">
              <caption className="sr-only">Performance results by test ID</caption>
              <thead>
                <tr className="border-border-base text-text-subtle border-b text-left text-xs">
                  <th scope="col" className="py-2.5 pr-3 font-medium">
                    Test ID
                  </th>
                  <th scope="col" className="py-2.5 pr-3 text-right font-medium">
                    Attempts
                  </th>
                  <th scope="col" className="py-2.5 pr-3 text-right font-medium">
                    Displayed
                  </th>
                  <th scope="col" className="py-2.5 pr-3 text-right font-medium">
                    Failed
                  </th>
                  <th scope="col" className="py-2.5 pr-3 text-right font-medium">
                    Median lookup
                  </th>
                  <th scope="col" className="py-2.5 pr-3 text-right font-medium">
                    Median record
                  </th>
                  <th scope="col" className="py-2.5 pr-3 text-right font-medium">
                    Median response
                  </th>
                  <th scope="col" className="py-2.5 font-medium">
                    <span className="sr-only">Download</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-border-base divide-y tabular-nums">
                {tests.map((test) => (
                  <tr key={test.testId}>
                    <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                      {test.testId}
                    </th>
                    <td className="py-2.5 pr-3 text-right">{test.attempts}</td>
                    <td className="py-2.5 pr-3 text-right">{test.succeeded}</td>
                    <td
                      className={`py-2.5 pr-3 text-right ${test.failed > 0 ? "text-warning font-medium" : ""}`}
                    >
                      {test.failed}
                    </td>
                    <td className="py-2.5 pr-3 text-right">{ms(test.medianLookupMs)}</td>
                    <td className="py-2.5 pr-3 text-right">{ms(test.medianRecordMs)}</td>
                    <td className="py-2.5 pr-3 text-right">{ms(test.medianResponseMs)}</td>
                    <td className="py-2.5 text-right">
                      <a
                        href={`/api/performance/export?test=${encodeURIComponent(test.testId)}`}
                        download
                        className="text-primary font-medium underline-offset-2 hover:underline"
                      >
                        CSV<span className="sr-only"> for {test.testId}</span>
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </section>
  );
}
