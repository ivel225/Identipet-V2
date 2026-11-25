import "server-only";

import type { Barangay, Owner, Pet, vaccinationStanding } from "@identipet/domain";
import { DATA_SOURCE } from "@/lib/data/source";
import * as fixtures from "@/lib/data/repository.fixtures";
import type { OfflineRegisterTag } from "@/lib/data/repository.types";
import { createClient } from "@/lib/supabase/server";
import { type EncodedRegisterPart } from "./parts";

export interface RegisterSource {
  owners: Pick<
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
  >[];
  pets: Pick<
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
  >[];
  barangays: Pick<Barangay, "id" | "code" | "name">[];
  vaccinations: (Parameters<typeof vaccinationStanding>[0][number] & { petId: string })[];
  tags: OfflineRegisterTag[];
}

export async function loadRegisterSource(): Promise<RegisterSource> {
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
  const { data, error } = await client.rpc("read_offline_register_source");
  if (error || !data) throw new Error("Offline register source is unavailable.");
  return data as RegisterSource;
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
