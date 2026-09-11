import { TagIdEditor } from "@/components/tags/tag-id-editor";
import { Badge, ButtonLink, Card, PageHeader } from "@/components/ui/primitives";
import { EmptyState, PermissionDeniedState } from "@/components/ui/states";
import { listUnassignedTags } from "@/lib/data/repository";
import { requireCapability } from "@/lib/session/guard";
import { pilotDateOf } from "@identipet/domain";

export const metadata = { title: "Tag storage" };

/**
 * Tag storage: every tag with an ID and no animal yet.
 *
 * A blank tag scanned on the Scan page is numbered and written on the spot,
 * and lands here until somebody links it — from a pet's record, or when
 * registering the pet. Two kinds, and the difference decides what to do next:
 *
 *   * ready to link — written and read back, so the chip is known to carry
 *     its code;
 *   * scan once to confirm — issued, but never read back. It may never have
 *     reached a chip, which is exactly why it cannot be linked yet.
 *
 * Behind `manage_tags`, like every other tag operation. The page is refused
 * here by direct URL as well as left out of the navigation, and the rows
 * behind it are refused by RLS regardless.
 */
export default async function TagStoragePage() {
  const { allowed } = await requireCapability("manage_tags");
  if (!allowed) return <PermissionDeniedState what="tag storage" />;

  const tags = await listUnassignedTags();
  const ready = tags.filter((tag) => tag.status === "active").length;

  return (
    <>
      <PageHeader
        title="Tag storage"
        description="Tags that have an ID but are not linked to a pet yet."
        actions={<ButtonLink href="/scan">Add a tag</ButtonLink>}
      />

      {tags.length === 0 ? (
        <EmptyState
          title="No tags in storage"
          description="Scan a blank tag on the Scan page. It gets an ID, is written, and appears here until it is linked to a pet."
        />
      ) : (
        <Card>
          <p className="text-text-muted mb-3 text-sm">
            {tags.length} in storage · {ready} ready to link
          </p>
          <ul className="divide-border-base divide-y">
            {tags.map((tag) => (
              <li
                key={tag.id}
                data-testid="stock-tag"
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0"
              >
                <TagIdEditor tagId={tag.id} label={tag.label ?? ""} size="small" />
                {tag.status === "active" ? (
                  <Badge tone="success">Ready to link</Badge>
                ) : (
                  <Badge tone="warning">Scan once to confirm</Badge>
                )}
                <time
                  dateTime={tag.issuedAt}
                  className="text-text-subtle ml-auto text-xs tabular-nums"
                >
                  Created {pilotDateOf(tag.issuedAt) ?? tag.issuedAt}
                </time>
              </li>
            ))}
          </ul>
          <p className="border-border-base text-text-subtle mt-3 border-t pt-3 text-xs">
            Link a tag from a pet&rsquo;s record under Collar tag, or choose it when registering the
            pet. The ID is printed on the tag, not written to the chip.
          </p>
        </Card>
      )}
    </>
  );
}
