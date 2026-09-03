import { z } from "zod";
import type { RateLimitOptions } from "./rate-limit";
import type { Capability, UserRole } from "./types";

/**
 * What a device may ask the server, beyond scanning and syncing.
 *
 * The field app cannot call Server Actions — those are a framework mechanism
 * that only a Next.js client can invoke — so anything the phone needs which
 * the browser does through an action needs an HTTP endpoint here, with the
 * same guard written out again.
 *
 * "Again" is the risk. Every path below duplicates a rule the web app already
 * enforces, and a duplicated rule is one that can drift. The mitigation is
 * that both sides call the SAME capability check and the same repository, so
 * what is duplicated is the plumbing rather than the decision.
 */

export const AUTH_TOKEN_PATH = "/api/auth/token";
export const TAGS_ISSUE_PATH = "/api/tags/issue";
export const PETS_SEARCH_PATH = "/api/pets/search";

/**
 * Sign-in attempts, per EMAIL rather than per address.
 *
 * The attack worth stopping is guessing one account's password. Limiting by IP
 * instead would put the whole office behind one municipal NAT address on a
 * single budget, so one person fat-fingering their password twice would lock
 * out the front desk — and an attacker on a phone network would sail past it
 * on a different address anyway.
 *
 * Ten attempts in five minutes is generous for somebody who genuinely forgot,
 * and useless for anybody working through a list.
 */
export const AUTH_RATE_LIMIT: RateLimitOptions = { limit: 10, windowMs: 5 * 60_000 };

/** Issuing tags from a device. Deliberately tighter than scanning. */
export const TAG_ISSUE_RATE_LIMIT: RateLimitOptions = { limit: 30, windowMs: 60_000 };

/** Searching the register from a device. */
export const PET_SEARCH_RATE_LIMIT: RateLimitOptions = { limit: 60, windowMs: 60_000 };

/**
 * Sign in, or exchange a refresh token.
 *
 * One endpoint with two shapes rather than two endpoints, because they return
 * the same thing and a device treats them the same way: both answers are "here
 * is a live session" or "sign in again".
 */
export const deviceAuthRequestSchema = z.union([
  z.object({
    grant: z.literal("password"),
    email: z.string().trim().min(1).max(320),
    password: z.string().min(1).max(200),
  }),
  z.object({
    grant: z.literal("refresh"),
    refreshToken: z.string().min(1).max(4096),
  }),
]);

export type DeviceAuthRequest = z.infer<typeof deviceAuthRequestSchema>;

/**
 * A live session, as a device holds it.
 *
 * Carries the display name, role and EFFECTIVE capabilities so the app can
 * show who is signed in and decide which controls to offer, without a second
 * round trip. None of it is TRUSTED for authorisation — every endpoint
 * resolves the caller from the token itself, because a device can put whatever
 * it likes in its own storage.
 *
 * `capabilities` is sent rather than derived on the device for two reasons.
 * Deriving it would put a second copy of the permission matrix in the field
 * app, which is precisely what this package exists to prevent; and the matrix
 * alone is not the answer anyway, because per-person exceptions live in the
 * database and a device cannot see them. Somebody granted `manage_tags` as an
 * exception would otherwise be refused a control the server would have allowed.
 */
export interface DeviceSession {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. The device refreshes before this, not after. */
  expiresAt: number;
  profileId: string;
  displayName: string;
  role: UserRole;
  capabilities: Capability[];
}

export const petSearchQuerySchema = z.object({
  q: z.string().trim().min(2).max(80),
});

/** A pet a blank tag could be assigned to. Mirrors the web action's shape. */
export interface DeviceTaggablePet {
  id: string;
  name: string;
  species: string;
  ownerName: string;
  /** A pet may not hold two live tags. Reported so the list can say why. */
  hasLiveTag: boolean;
}

export const tagIssueRequestSchema = z.object({
  petId: z.uuid(),
});

/**
 * The response to issuing a tag from a device.
 *
 * `payload` is the plaintext to write, returned exactly once and never stored.
 * It is the only place in the system where a secret crosses the wire in a
 * response, which is why the route that produces it is capability-gated,
 * rate-limited and audited.
 */
export interface DeviceTagIssued {
  tagId: string;
  payload: string;
  petName: string;
}
