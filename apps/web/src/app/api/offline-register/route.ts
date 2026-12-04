import { randomUUID } from "node:crypto";
import { spendRateLimit } from "@/lib/rate-limit/limiter";
import { getApiViewer } from "@/lib/session/viewer";
import { formatAge, type OfflineRegisterSnapshot, vaccinationStanding } from "@identipet/domain";
import { encodeRegisterParts, MAX_PART_BYTES, MAX_PARTS } from "./parts";
import { loadRegisterSource, loadSnapshotPart, saveSnapshot, type RegisterSource } from "./store";

const NO_STORE = { "Cache-Control": "no-store, private" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function buildSnapshot(
  includeCreatedAt: boolean,
  snapshotId?: string,
): Promise<OfflineRegisterSnapshot> {
  const { owners, pets, barangays, vaccinations, tags } =
    await loadRegisterSource(includeCreatedAt);
  const generated = new Date();
  const ownerNames = new Map(owners.map((owner) => [owner.id, owner.fullName]));
  const petIds = new Set(pets.map((pet) => pet.id));
  const tagDigests = new Set(tags.map((tag) => tag.tokenHash));
  if (
    ownerNames.size !== owners.length ||
    petIds.size !== pets.length ||
    tagDigests.size !== tags.length
  ) {
    throw new Error("Duplicate rows in offline register.");
  }
  const doses = new Map<string, RegisterSource["vaccinations"]>();
  for (const vaccination of vaccinations) {
    const existing = doses.get(vaccination.petId);
    if (existing) existing.push(vaccination);
    else doses.set(vaccination.petId, [vaccination]);
  }

  const snapshot: OfflineRegisterSnapshot = {
    generatedAt: generated.toISOString(),
    complete: true,
    snapshotId,
    owners: owners.map((owner) => ({
      id: owner.id,
      name: owner.fullName,
      version: owner.version,
      firstName: owner.firstName,
      middleName: owner.middleName,
      lastName: owner.lastName,
      barangayId: owner.barangayId,
      barangayName: owner.barangayName,
      registrationStatus: owner.registrationStatus,
      createdAt: includeCreatedAt ? owner.createdAt : undefined,
    })),
    pets: pets.map((pet) => ({
      id: pet.id,
      ownerId: pet.ownerId,
      ownerName: ownerNames.get(pet.ownerId) ?? "Unknown owner",
      version: pet.version,
      name: pet.name,
      species: pet.species,
      sex: pet.sex,
      breed: pet.breed,
      color: pet.color,
      markings: pet.distinguishingMarks,
      age: formatAge(pet.birthDate, generated),
      registrationStatus: pet.registrationStatus,
      vaccination: vaccinationStanding(doses.get(pet.id) ?? [], generated),
      createdAt: includeCreatedAt ? pet.createdAt : undefined,
    })),
    tags: tags.map((tag) => ({
      tokenDigest: tag.tokenHash,
      label: tag.label,
      status: tag.status,
      petId: tag.petId && petIds.has(tag.petId) ? tag.petId : null,
      inStorage: tag.petId === null && tag.status === "active",
    })),
    barangays: barangays.map(({ id, code, name }) => ({ id, code, name })),
  };
  return snapshot;
}

function refusal(status: number, error: string, headers: Record<string, string> = {}) {
  return Response.json(
    { error, complete: false },
    { status, headers: { ...NO_STORE, ...headers } },
  );
}

export async function GET(request: Request) {
  if (!/^Bearer\s+\S+$/i.test(request.headers.get("authorization")?.trim() ?? "")) {
    return refusal(401, "unauthorized");
  }
  const viewer = await getApiViewer(request);
  if (!viewer?.active) return refusal(401, "unauthorized");

  try {
    const profileId = viewer.profile.id;
    const budget = await spendRateLimit("offline_register", profileId);
    if (!budget.allowed) {
      return refusal(429, "rate_limited", { "Retry-After": String(budget.retryAfterSeconds) });
    }
    const params = new URL(request.url).searchParams;
    const requested = params.getAll("part");
    const identifiers = params.getAll("snapshotId");
    const snapshotId = identifiers[0];
    const part = requested.length === 0 ? 1 : Number(requested[0]);
    if (
      requested.length > 1 ||
      (requested.length === 1 && !/^[1-9]\d*$/.test(requested[0]!)) ||
      !Number.isInteger(part) ||
      part < 1 ||
      part > MAX_PARTS
    ) {
      return refusal(400, "invalid_part");
    }
    if (
      identifiers.length > 1 ||
      (snapshotId !== undefined && (!requested.length || !UUID.test(snapshotId)))
    ) {
      return refusal(400, "invalid_snapshot");
    }

    let body: string;
    if (snapshotId) {
      const saved = await loadSnapshotPart(profileId, snapshotId, part);
      if (!saved) return refusal(409, "snapshot_expired");
      if (saved.body === null) return refusal(400, "invalid_part");
      body = saved.body;
    } else {
      if (part > 1) return refusal(409, "snapshot_required");
      // Older phone builds validate snapshot row keys strictly.
      const snapshot = await buildSnapshot(
        params.get("includeCreatedAt") === "1",
        requested.length ? randomUUID() : undefined,
      );
      const parts = encodeRegisterParts(snapshot);
      if (parts.length > MAX_PARTS || parts.some(({ bytes }) => bytes > MAX_PART_BYTES)) {
        return refusal(413, "register_too_large");
      }
      if (!requested.length && parts.length > 1) return refusal(409, "paging_required");
      if (snapshot.snapshotId) {
        await saveSnapshot(profileId, snapshot.snapshotId, parts);
      }
      body = requested.length ? parts[0]!.body : JSON.stringify(snapshot);
    }

    return new Response(body, {
      headers: { ...NO_STORE, "Content-Type": "application/json" },
    });
  } catch {
    return refusal(503, "register_unavailable");
  }
}
