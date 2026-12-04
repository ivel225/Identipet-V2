import "server-only";

import type { Barangay, Owner, Pet, vaccinationStanding } from "@identipet/domain";
import { DATA_SOURCE } from "@/lib/data/source";
import * as fixtures from "@/lib/data/repository.fixtures";
import type { OfflineRegisterTag } from "@/lib/data/repository.types";
import { createClient } from "@/lib/supabase/server";
import { type EncodedRegisterPart } from "./parts";

export interface RegisterSource {
  owners: (Pick<
    Owner,
    | "id"
    | "firstName"
    | "middleName"
    | "lastName"
    | "fullName"
    | "version"
    | "barangayId"
    | "barangayName"
    | "registrationStatus"
  > & { createdAt?: string })[];
  pets: (Pick<
    Pet,
    | "id"
    | "ownerId"
    | "version"
    | "name"
    | "species"
    | "sex"
    | "breed"
    | "color"
    | "distinguishingMarks"
    | "birthDate"
    | "registrationStatus"
  > & { createdAt?: string })[];
  barangays: Pick<Barangay, "id" | "code" | "name">[];
  vaccinations: (Parameters<typeof vaccinationStanding>[0][number] & { petId: string })[];
  tags: OfflineRegisterTag[];
}

export async function loadRegisterSource(includeCreatedAt = false): Promise<RegisterSource> {
  if (DATA_SOURCE === "fixtures") {
    const [owners, pets, barangays, details] = await Promise.all([
      fixtures.listOwners(),
      fixtures.listPets(),
      fixtures.listBarangays(),
      fixtures.listOfflineRegisterDetails(),
    ]);
    return { owners, pets, barangays, ...details };
  }
  // One PostgreSQL statement, so all rows come from the same database view.
  const client = await createClient();
  if (includeCreatedAt) {
    const dated = await client.rpc("read_offline_register_source_dated");
    if (!dated.error && dated.data) return dated.data as RegisterSource;
    if (!dated.error || !["PGRST202", "42883"].includes(dated.error.code)) {
      throw new Error("Offline register source is unavailable.");
    }
  }
  const { data, error } = await client.rpc("read_offline_register_source");
  if (error || !data) throw new Error("Offline register source is unavailable.");
  const source = data as RegisterSource;
  if (!includeCreatedAt) return source;

  // The existing RPC pins which rows belong to the snapshot. Read only the
  // supplemental dates with the same staff client and join by that snapshot's IDs.
  const [ownerDates, petDates] = await Promise.all([
    loadRegistrationDates(client, "owners", source.owners),
    loadRegistrationDates(client, "pets", source.pets),
  ]);
  return {
    ...source,
    owners: source.owners.map((owner) => ({ ...owner, createdAt: ownerDates.get(owner.id) })),
    pets: source.pets.map((pet) => ({ ...pet, createdAt: petDates.get(pet.id) })),
  };
}

// PostgREST encodes UUID lists in the URL. At most 160 UUIDs keep the
// encoded filter under 6.3 KB. Limit concurrent lookups per table as well.
const DATE_BATCH_SIZE = 160;
const DATE_BATCH_CONCURRENCY = 8;

async function loadRegistrationDates(
  client: Awaited<ReturnType<typeof createClient>>,
  table: "owners" | "pets",
  snapshotRows: readonly { id: string }[],
): Promise<Map<string, string>> {
  const ids = snapshotRows.map(({ id }) => id);
  const dates = new Map<string, string>();
  for (let offset = 0; offset < ids.length;) {
    const requests = [];
    for (let batch = 0; batch < DATE_BATCH_CONCURRENCY && offset < ids.length; batch++) {
      const chunk = ids.slice(offset, offset + DATE_BATCH_SIZE);
      offset += chunk.length;
      requests.push(
        client.from(table).select("id,created_at").is("archived_at", null).in("id", chunk),
      );
    }
    for (const { data, error } of await Promise.all(requests)) {
      // The register can still be used with this table's dates absent.
      if (error || !data) return new Map();
      for (const { id, created_at } of data) dates.set(id, created_at);
    }
  }
  return dates;
}

const FIXTURE_TTL_MS = 10 * 60_000;
const fixtureSnapshots = new Map<string, { owner: string; parts: string[]; expires: number }>();

export async function saveSnapshot(
  profileId: string,
  snapshotId: string,
  parts: EncodedRegisterPart[],
) {
  const bodies = parts.map(({ body }) => body);
  if (DATA_SOURCE === "fixtures") {
    const now = Date.now();
    for (const [id, snapshot] of fixtureSnapshots) {
      if (snapshot.expires <= now) fixtureSnapshots.delete(id);
    }
    fixtureSnapshots.set(snapshotId, {
      owner: profileId,
      parts: bodies,
      expires: now + FIXTURE_TTL_MS,
    });
    return;
  }

  const client = await createClient();
  const { error } = await client.rpc("save_offline_register_snapshot", {
    p_snapshot_id: snapshotId,
    p_parts: bodies,
  });
  if (error) throw new Error("Offline register snapshot could not be saved.");
}

export async function loadSnapshotPart(
  profileId: string,
  snapshotId: string,
  part: number,
): Promise<{ body: string | null } | null> {
  if (DATA_SOURCE === "fixtures") {
    const snapshot = fixtureSnapshots.get(snapshotId);
    if (!snapshot || snapshot.owner !== profileId || snapshot.expires <= Date.now()) return null;
    return { body: snapshot.parts[part - 1] ?? null };
  }

  const client = await createClient();
  const { data, error } = await client.rpc("read_offline_register_part", {
    p_snapshot_id: snapshotId,
    p_part: part,
  });
  if (error) throw new Error("Offline register part could not be read.");
  return data as { body: string | null } | null;
}
