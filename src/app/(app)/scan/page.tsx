import { ScanPanel } from "@/components/scan/scan-panel";
import { PageHeader } from "@/components/ui/primitives";
import { DEV_TOKENS } from "@/lib/data/fixtures";
import { DATA_SOURCE } from "@/lib/data/repository";

export const metadata = { title: "Scan Tag" };

export default function ScanPage() {
  return (
    <>
      <PageHeader
        title="Scan a collar tag"
        description="Identify a registered pet by tapping its NTAG215 collar tag, or by entering the tag code."
      />

      <ScanPanel />

      {DATA_SOURCE === "fixtures" ? (
        <details className="border-border-base bg-surface-sunken mt-6 rounded-xl border p-4 text-sm">
          <summary className="cursor-pointer font-medium">Test codes for local development</summary>
          <p className="text-text-muted mt-2">
            No physical tags are needed to exercise each outcome. Paste one of these into the code
            field above. These exist only while the app runs on fixtures — the real system stores
            only a hash of each token and never a plaintext code.
          </p>
          <ul className="mt-2 space-y-1 font-mono text-xs">
            {Object.keys(DEV_TOKENS).map((token) => (
              <li key={token}>{token}</li>
            ))}
            <li>not-a-valid-tag-code — malformed</li>
            <li>00000000000000000000000000000000 — unknown</li>
          </ul>
        </details>
      ) : null}
    </>
  );
}
