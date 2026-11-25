import type { OfflineRegisterSnapshot } from "@identipet/domain";

export const MAX_PART_BYTES = 3_000_000;
export const MAX_PARTS = 200;

type Rows = Pick<OfflineRegisterSnapshot, "owners" | "pets" | "tags" | "barangays">;

function emptyRows(): Rows {
  return { owners: [], pets: [], tags: [], barangays: [] };
}

function jsonRowBytes(rows: readonly unknown[]): number {
  // Allow a comma after every row. That costs at most one extra byte per array.
  return rows.reduce<number>((sum, row) => sum + Buffer.byteLength(JSON.stringify(row)) + 1, 0);
}

export interface EncodedRegisterPart {
  body: string;
  bytes: number;
}

/** Keep related rows together and count UTF-8 bytes, including the response envelope. */
export function encodeRegisterParts(snapshot: OfflineRegisterSnapshot): EncodedRegisterPart[] {
  const byOwner = new Map<string, Rows>();
  const petOwners = new Map(snapshot.pets.map((pet) => [pet.id, pet.ownerId]));
  const finalTags: Rows["tags"] = [];

  function household(id: string): Rows {
    let rows = byOwner.get(id);
    if (!rows) {
      rows = emptyRows();
      byOwner.set(id, rows);
    }
    return rows;
  }

  for (const owner of snapshot.owners) household(owner.id).owners.push(owner);
  // A pet can remain visible when its owner is archived or unavailable.
  for (const pet of snapshot.pets) household(pet.ownerId).pets.push(pet);
  for (const tag of snapshot.tags) {
    const ownerId = tag.status === "active" && tag.petId ? petOwners.get(tag.petId) : undefined;
    if (ownerId) household(ownerId).tags.push(tag);
    else finalTags.push(tag);
  }

  const header = {
    generatedAt: snapshot.generatedAt,
    complete: snapshot.complete,
    snapshotId: snapshot.snapshotId,
  };
  const envelopeBytes = Buffer.byteLength(
    JSON.stringify({ ...header, part: MAX_PARTS, parts: MAX_PARTS, ...emptyRows() }),
  );
  const pages: Rows[] = [];
  let current = { ...emptyRows(), barangays: snapshot.barangays };
  let bytes = envelopeBytes + jsonRowBytes(current.barangays);

  function append(group: Rows) {
    const size = jsonRowBytes(group.owners) + jsonRowBytes(group.pets) + jsonRowBytes(group.tags);
    if (bytes > envelopeBytes && bytes + size > MAX_PART_BYTES) {
      pages.push(current);
      current = emptyRows();
      bytes = envelopeBytes;
    }
    for (const owner of group.owners) current.owners.push(owner);
    for (const pet of group.pets) current.pets.push(pet);
    for (const tag of group.tags) current.tags.push(tag);
    bytes += size;
  }

  // Locale-independent order keeps chunk boundaries stable on different instances.
  for (const id of [...byOwner.keys()].sort()) append(byOwner.get(id)!);
  for (const tag of finalTags) append({ ...emptyRows(), tags: [tag] });
  pages.push(current);

  return pages.map((page, index) => {
    const body = JSON.stringify({ ...header, part: index + 1, parts: pages.length, ...page });
    return { body, bytes: Buffer.byteLength(body) };
  });
}
