/**
 * NFC tag payload handling.
 *
 * Wire format:  identipet:v1:<32 lowercase hex characters>
 *
 * The token is 128 bits of randomness and carries NO meaning. It is not a
 * database id, not a pet name, not an owner reference — nothing about the
 * animal or the household can be recovered from a stolen tag. Resolution
 * happens server-side against a stored SHA-256 of the token, so even a full
 * database leak does not let anyone forge a tag.
 *
 * Parsing is deliberately strict and total: every malformed input maps to a
 * named reason rather than a thrown error, because "what exactly was wrong
 * with this tag" is something field staff need shown on screen.
 */

export const TAG_PAYLOAD_PREFIX = "identipet:v1:";
export const TAG_TOKEN_LENGTH = 32; // 128 bits, hex-encoded

const TOKEN_PATTERN = /^[0-9a-f]{32}$/;

export type TagPayloadParseFailure =
  | "empty"
  | "not_a_string"
  | "wrong_scheme"
  | "unsupported_version"
  | "missing_token"
  | "malformed_token";

export type TagPayloadParseResult =
  { ok: true; token: string } | { ok: false; reason: TagPayloadParseFailure; detail: string };

/** Builds the exact string to write to an NDEF record. */
export function formatTagPayload(token: string): string {
  if (!TOKEN_PATTERN.test(token)) {
    throw new Error("Refusing to format a tag payload from a non-conforming token.");
  }
  return `${TAG_PAYLOAD_PREFIX}${token}`;
}

/**
 * Normalises whatever a human or scanner produced into a canonical payload.
 *
 * Accepts a full `identipet:v1:<token>` string (what an NDEF tag or QR code
 * carries) or a bare token (what someone types from the code printed on the
 * tag). Lives here rather than in each client because otherwise every caller
 * grows its own slightly different version, and the web app, the mobile app
 * and the server end up disagreeing about what counts as a valid input.
 *
 * This only reshapes the string. Validity is still decided by parseTagPayload.
 *
 * ## Everything is lowercased, including an already-prefixed payload
 *
 * It used to test `trimmed.toLowerCase().startsWith(prefix)` and then return
 * `trimmed` — recognising a shouted prefix and handing it back still shouted.
 * `parseTagPayload` compares the scheme segment exactly, so the result was
 * refused as `wrong_scheme`: "This tag was not issued by IdentiPet", about a
 * tag this system issued. The same token typed as a BARE token worked, because
 * that branch did lowercase it, so one tag read two ways gave opposite answers
 * and the wrong one accused the tag.
 *
 * Not a hypothetical case. QR's alphanumeric mode encodes uppercase only —
 * it is the mode a short payload like this gets encoded in, because it is
 * smaller — so a scanner reading a printed code hands this function
 * `IDENTIPET:V1:...`. The token is hex and the prefix is lowercase, so
 * lowercasing the whole string is not merely safe, it is the canonical form.
 */
export function toTagPayload(input: string): string {
  const trimmed = input.trim().toLowerCase();
  return trimmed.startsWith(TAG_PAYLOAD_PREFIX) ? trimmed : `${TAG_PAYLOAD_PREFIX}${trimmed}`;
}

export function parseTagPayload(input: unknown): TagPayloadParseResult {
  if (typeof input !== "string") {
    return {
      ok: false,
      reason: "not_a_string",
      detail: "The tag did not contain a text record.",
    };
  }

  const trimmed = input.trim();

  if (trimmed.length === 0) {
    return { ok: false, reason: "empty", detail: "The tag is blank." };
  }

  const segments = trimmed.split(":");

  if (segments[0] !== "identipet") {
    return {
      ok: false,
      reason: "wrong_scheme",
      detail: "This tag was not issued by IdentiPet.",
    };
  }

  if (segments.length < 3 || segments[1] === undefined) {
    return {
      ok: false,
      reason: "missing_token",
      detail: "The tag is missing its identifier.",
    };
  }

  if (segments[1] !== "v1") {
    return {
      ok: false,
      reason: "unsupported_version",
      detail: `This tag uses format ${segments[1]}, which this app version cannot read.`,
    };
  }

  // Reject trailing segments outright rather than ignoring them — an unexpected
  // suffix means the tag is not what we think it is.
  if (segments.length !== 3) {
    return {
      ok: false,
      reason: "malformed_token",
      detail: "The tag identifier has unexpected extra content.",
    };
  }

  const token = segments[2];

  if (!TOKEN_PATTERN.test(token)) {
    return {
      ok: false,
      reason: "malformed_token",
      detail: "The tag identifier is not a valid 128-bit token.",
    };
  }

  return { ok: true, token };
}

/**
 * Generates a token using the platform CSPRNG.
 *
 * Only ever called server-side — tokens are issued by the server so a client
 * cannot choose its own. Exported here so the format lives in exactly one file.
 */
export function generateTagToken(): string {
  const bytes = new Uint8Array(16); // 128 bits
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Human-readable explanation for each failure, for the scan error screen. */
export const PARSE_FAILURE_MESSAGES: Record<TagPayloadParseFailure, string> = {
  empty: "This tag is blank. It may never have been written.",
  not_a_string: "This tag holds no readable text record.",
  wrong_scheme: "This tag was not issued by IdentiPet.",
  unsupported_version: "This tag uses a newer format. Update the app.",
  missing_token: "This tag is incomplete and cannot be identified.",
  malformed_token: "This tag's identifier is damaged or invalid.",
};
