import {
  listBarangays,
  listOfflineRegisterDetails,
  listOwners,
  listPets,
} from "@/lib/data/repository";
import { spendRateLimit } from "@/lib/rate-limit/limiter";
import { getApiViewer } from "@/lib/session/viewer";
import {
  formatAge,
  type OfflineRegisterSnapshot,
  type VaccinationRecord,
  vaccinationStanding,
} from "@identipet/domain";
import { encodeRegisterParts, MAX_PART_BYTES, MAX_PARTS, type EncodedRegisterPart } from "./parts";

const NO_STORE = { "Cache-Control": "no-store, private" };
const SNAPSHOT_TTL_MS = 2 * 60_000;
const CACHE_BYTES = 96_000_000;

interface Snapshot {
  parts: EncodedRegisterPart[];
  bytes: number;
  expires: number;
}

const snapshots = new Map<string, Snapshot>();
const building = new Map<string, Promise<Snapshot>>();

function remember(profileId: string, snapshot: Snapshot) {
  const now = Date.now();
  for (const [id, saved] of snapshots) {
    if (saved.expires <= now) snapshots.delete(id);
  }
  snapshots.delete(profileId);
  if (snapshot.bytes > CACHE_BYTES) return;
  let total = snapshot.bytes;
  for (const current of snapshots.values()) total += current.bytes;
  for (const [id, current] of snapshots) {
    if (total <= CACHE_BYTES) break;
    snapshots.delete(id);
    total -= current.bytes;
  }
  snapshots.set(profileId, snapshot);
}

async function buildSnapshot(): Promise<Snapshot> {
  const generated = new Date();
  const [owners, pets, barangays, details] = await Promise.all([
    listOwners({}, true),
    listPets({}, true),
    listBarangays(),
    listOfflineRegisterDetails(),
  ]);
  const ownerNames = new Map(owners.map((owner) => [owner.id, owner.fullName]));
  const petIds = new Set(pets.map((pet) => pet.id));
  const tagDigests = new Set(details.tags.map((tag) => tag.tokenHash));
  if (
    ownerNames.size !== owners.length ||
    petIds.size !== pets.length ||
    tagDigests.size !== details.tags.length
  ) {
    throw new Error("Duplicate rows in offline register.");
  }
  const doses = new Map<string, VaccinationRecord[]>();
  for (const vaccination of details.vaccinations) {
    const existing = doses.get(vaccination.petId);
    if (existing) existing.push(vaccination);
    else doses.set(vaccination.petId, [vaccination]);
  }

  const snapshot: OfflineRegisterSnapshot = {
    generatedAt: generated.toISOString(),
    complete: true,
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
    })),
    tags: details.tags.map((tag) => ({
      tokenDigest: tag.tokenHash,
      label: tag.label,
      status: tag.status,
      petId: tag.petId && petIds.has(tag.petId) ? tag.petId : null,
      inStorage: tag.petId === null && tag.status === "active",
    })),
    barangays: barangays.map(({ id, code, name }) => ({ id, code, name })),
  };
  const parts = encodeRegisterParts(snapshot);
  if (parts.length > MAX_PARTS) throw new Error("Too many offline register parts.");
  return {
    parts,
    bytes: parts.reduce((sum, page) => sum + page.bytes, 0),
    expires: Date.now() + SNAPSHOT_TTL_MS,
  };
}

function getSnapshot(profileId: string, part: number): Promise<Snapshot> {
  const pending = building.get(profileId);
  if (pending) return pending;
  const saved = snapshots.get(profileId);
  if (part > 1 && saved && saved.expires > Date.now()) return Promise.resolve(saved);
  snapshots.delete(profileId);

  // A new read is fresh. Continuations can reuse its exact parts on this instance.
  const fresh = buildSnapshot()
    .then((snapshot) => {
      remember(profileId, snapshot);
      return snapshot;
    })
    .finally(() => building.delete(profileId));
  building.set(profileId, fresh);
  return fresh;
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
    const requested = new URL(request.url).searchParams.getAll("part");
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
    const snapshot = await getSnapshot(profileId, part);
    const selected = snapshot.parts[part - 1];
    if (!selected) return refusal(400, "invalid_part");
    if (selected.bytes > MAX_PART_BYTES) return refusal(413, "register_too_large");

    // An older app cannot assemble a paged result. Never let it save only part 1 as complete.
    let body = selected.body;
    if (requested.length === 0) {
      if (snapshot.parts.length > 1) return refusal(409, "paging_required");
      const { part: _part, parts: _parts, ...legacy } = JSON.parse(body) as OfflineRegisterSnapshot;
      body = JSON.stringify(legacy);
    }
    return new Response(body, {
      headers: { ...NO_STORE, "Content-Type": "application/json" },
    });
  } catch {
    return refusal(503, "register_unavailable");
  }
}
