import { ScanPanel } from "@/components/scan/scan-panel";
import { PageHeader } from "@/components/ui/primitives";
import { DEV_TOKENS } from "@/lib/data/fixtures";
import { DATA_SOURCE } from "@/lib/data/repository";
import { getViewer } from "@/lib/session/viewer";
import { can } from "@identipet/domain";

export const metadata = { title: "Scan tag" };

export default async function ScanPage() {
  /*
    Whether to OFFER tag assignment, never whether to allow it.

    `searchPetsForTagging` and `issueTag` each check `manage_tags` for
    themselves. This only keeps a control off the screen of somebody who would
    be refused by it — field personnel open this screen constantly and do not
    issue tags.
  */
  const viewer = await getViewer();
  const canManageTags = viewer ? can(viewer, "manage_tags") : false;
  // Copy only: registration itself is refused by the server and the database.
  const canRegister = viewer ? can(viewer, "register_records") : false;

  return (
    <>
      <PageHeader
        title="Scan a collar tag"
        description="Identify a registered pet by tapping its NTAG215 collar tag, or by entering the ID printed on it."
      />

      <ScanPanel
        canManageTags={canManageTags}
        canRegister={canRegister}
        profileId={viewer?.profile.id ?? ""}
      />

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
