import { z } from "zod";

export const OFFLINE_REGISTER_PATH = "/api/offline-register";

const registrationStatus = z.enum(["draft", "pending", "verified", "rejected"]);
const nullableText = z.string().nullable();
const createdAt = z.iso.datetime({ offset: true }).optional();

const offlineOwner = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  firstName: z.string(),
  middleName: nullableText,
  lastName: z.string(),
  barangayId: nullableText,
  barangayName: nullableText,
  registrationStatus,
  version: z.number().int().positive(),
  createdAt,
});

const offlinePet = z.strictObject({
  id: z.string().min(1),
  ownerId: z.string().min(1),
  ownerName: z.string(),
  name: z.string(),
  species: z.enum(["dog", "cat", "other"]),
  sex: z.enum(["male", "female", "unknown"]),
  breed: nullableText,
  color: nullableText,
  markings: nullableText,
  age: z.string(),
  registrationStatus,
  version: z.number().int().positive(),
  vaccination: z.enum(["current", "due_soon", "overdue", "none"]),
  createdAt,
});

const offlineTag = z
  .strictObject({
    tokenDigest: z.string().regex(/^[0-9a-f]{64}$/),
    label: nullableText,
    status: z.enum(["active", "replaced", "revoked"]),
    petId: nullableText,
    inStorage: z.boolean(),
  })
  .refine((tag) => !tag.inStorage || (tag.status === "active" && tag.petId === null));

/** The phone replaces its saved register only after accepting a complete copy. */
export const offlineRegisterSnapshotSchema = z.strictObject({
  generatedAt: z.iso.datetime(),
  complete: z.boolean(),
  snapshotId: z.uuid().optional(),
  part: z.number().int().positive().optional(),
  parts: z.number().int().positive().optional(),
  owners: z.array(offlineOwner),
  pets: z.array(offlinePet),
  tags: z.array(offlineTag),
  barangays: z.array(z.strictObject({ id: z.string().min(1), code: z.string(), name: z.string() })),
});

export type OfflineRegisterSnapshot = z.infer<typeof offlineRegisterSnapshotSchema>;
