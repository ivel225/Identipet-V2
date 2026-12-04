import Constants from "expo-constants";
import {
  looksLikeTagLabel,
  parseServerTiming,
  SYNC_LOG_PATH,
  syncLogUploadResponseSchema,
  type ServerSplit,
  type SyncLogEntry,
} from "@identipet/domain";
import {
  DEV_ROLE_HEADER,
  OWNERS_SEARCH_PATH,
  OWNER_DETAIL_PATH,
  OFFLINE_REGISTER_PATH,
  PETS_LIST_PATH,
  PET_DETAIL_PATH,
  PETS_SEARCH_PATH,
  SCAN_RESOLVE_PATH,
  SUMMARY_PATH,
  ARCHIVE_PATH,
  AUDIT_PATH,
  USERS_PATH,
  OWNERS_SIMILAR_PATH,
  VACCINATIONS_DUE_PATH,
  TAGS_STOCK_PATH,
  TAGS_ISSUE_PATH,
  parseTagPayload,
  toTagPayload,
  type DeviceBrowsePage,
  type DeviceOwnerDetail,
  type DeviceOwnerSummary,
  type DevicePetDetail,
  type DevicePetSummary,
  type DeviceRegisterCounts,
  type DeviceTagIssued,
  type DeviceArchive,
  type DeviceAuditLog,
  type DeviceUserAction,
  type DeviceUserAdmin,
  type DeviceDueList,
  type DeviceSimilarOwner,
  type DeviceTagSummary,
  type DeviceTaggablePet,
  type PageMeta,
  type ScanResolution,
  type UserRole,
} from "@identipet/domain";

/**
 * Client for the web app's HTTP API.
 *
 * The base URL is BUILT IN rather than typed. A phone cannot reach the office
 * machine on `localhost` — that is the phone itself — so it needs the
 * machine's address on this network, and asking a field officer to type one
 * before they can sign in is asking them to know something the app already
 * does.
 *
 * It is still overridable from Settings, because the built-in answer can be
 * wrong: a laptop's address changes when its lease does.
 */

/**
 * The HTTP door. Not 3000, which is HTTPS with a self-signed certificate.
 *
 * A browser offers to accept that certificate once; a native app does not —
 * the handshake fails and surfaces as a network error that says nothing about
 * certificates. `dev-https.mjs` opens this plain door for exactly this caller.
 */
const API_PORT = 3001;

/**
 * Where this app talks to, decided at build time in three steps.
 *
 *   1. `EXPO_PUBLIC_API_URL`, if the build sets one. An installed app for the
 *      office would be built with this, and then never asks anything else.
 *   2. The host that served this bundle. Metro tells the app its own address
 *      — `hostUri` is something like `192.168.1.4:8081` — and the server is
 *      the same machine on another port. So a development build follows the
 *      laptop automatically, including after its address changes, which the
 *      hand-typed value could not.
 *   3. `localhost`, which is right only in a simulator on the same machine.
 *
 * Step 2 is what makes this "built in" rather than "configured". It was found
 * by asking why a sign-in screen had a server field on it at all: the answer
 * was that nothing had ever asked the bundler where it came from.
 */
function builtInApiUrl(): string {
  const explicit = process.env.EXPO_PUBLIC_API_URL;
  if (explicit && explicit.trim() !== "") return explicit.trim();

  /*
    `hostUri` carries a port and may carry a path. Only the host is wanted,
    and an IPv6 literal keeps its brackets — hence a lastIndexOf on the colon
    rather than a split.
  */
  const hostUri = Constants.expoConfig?.hostUri;
  if (hostUri) {
    const authority = hostUri.split("/")[0];
    const colon = authority.lastIndexOf(":");
    const host = colon > authority.lastIndexOf("]") ? authority.slice(0, colon) : authority;
    if (host) return `http://${host}:${API_PORT}`;
  }

  return "http://localhost:3000";
}

export const DEFAULT_API_URL = builtInApiUrl();

/**
 * What a 401 says to the person holding the phone.
 *
 * One sentence, shared by every endpoint here, because a lapsed session is the
 * same event whichever screen noticed it and the remedy is the same too. The
 * server's own phrase for it is "No session." — correct for a log, useless at
 * a doorstep, and actively misleading when a screen puts it under a heading
 * about the server being broken.
 */
const SIGNED_OUT = "This phone is no longer signed in. Sign in again on the Settings tab.";

export type ScanRequestOutcome =
  | { kind: "resolved"; resolution: ScanResolution }
  /** The device could not reach the server at all — distinct from "unknown tag". */
  | { kind: "offline"; message: string }
  /**
   * The session is gone: revoked, expired beyond refreshing, or the account
   * deactivated mid-shift. Separate from `server_error` because it is neither
   * the server's fault nor a fault at all — it is an ordinary state with an
   * obvious remedy, and it was found reporting itself as "Server error: No
   * session." to somebody standing at a doorstep. That sentence sends a field
   * officer looking for an outage instead of to the Settings tab.
   */
  | { kind: "signed_out"; message: string }
  /** The server answered, but not with a resolution. */
  | { kind: "server_error"; status: number; message: string };

/**
 * How a request identifies itself.
 *
 * `accessToken` is the real credential and takes precedence. `role` is the
 * development stand-in, which the server accepts ONLY while it runs on fixture
 * data — `viewerFromDevHeader` is gated on the same flag that turns the fake
 * session off. So a build pointed at a real database and not signed in is
 * simply nobody, which is the correct answer rather than a silent downgrade.
 */
export interface RequestIdentity {
  baseUrl: string;
  accessToken?: string | null;
  role: UserRole;
  timeoutMs?: number;
  /**
   * Performance testing's retrieval span: `start` immediately before the
   * request is sent, `end` once its body has been read (or it failed). Not
   * called at all for input rejected before anything was sent.
   */
  timing?: RequestTiming;
}

export interface RequestTiming {
  start(): void;
  /** With what the server said about the request (`Server-Timing`), if it said. */
  end(split?: ServerSplit | null): void;
}

/** The server's account of a response, if it gave one. */
function splitOf(response: Response | undefined): ServerSplit | null {
  try {
    return parseServerTiming(response?.headers?.get?.("server-timing"));
  } catch {
    return null;
  }
}

/** Authorization when there is a token, the dev role header otherwise. */
export function identityHeaders(identity: RequestIdentity): Record<string, string> {
  return identity.accessToken
    ? { Authorization: `Bearer ${identity.accessToken}` }
    : { [DEV_ROLE_HEADER]: identity.role };
}

export async function resolveTag(
  input: string,
  options: RequestIdentity & { clientEventId?: string },
): Promise<ScanRequestOutcome> {
  /*
    A printed tag ID (CDO-000001), typed by staff, goes to the server as typed:
    it resolves by label there (lib/scan/resolve.ts), the same as on the
    console. It used to be checked here as if it were a chip's code, and so was
    refused as "not a tag ID" without ever being looked up.
  */
  const typedLabel = looksLikeTagLabel(input.trim());
  const payload = typedLabel ? input.trim() : toTagPayload(input);

  // Reject locally-invalid codes before spending a round trip. The server
  // re-validates regardless — this is a courtesy, not a control, and it means
  // a malformed tag still reports instantly with no signal.
  const parsed = typedLabel ? null : parseTagPayload(payload);
  if (parsed && !parsed.ok) {
    return { kind: "resolved", resolution: { result: "malformed", detail: parsed.detail } };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

  let served: Response | undefined;
  try {
    options.timing?.start();
    const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}${SCAN_RESOLVE_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...identityHeaders(options),
      },
      // The event id lets a lookup that timed out and the offline log saved
      // after it be recognised as one scan by the server.
      body: JSON.stringify(
        options.clientEventId ? { payload, clientEventId: options.clientEventId } : { payload },
      ),
      signal: controller.signal,
    });
    served = response;

    /*
      401 means this device is no longer signed in — the session was revoked,
      the refresh was refused, or the account was deactivated during the shift.
      Reported as its own outcome rather than as a server error, because the
      server's own words for it ("No session.") reached the scan screen under a
      "Server error" heading, which tells somebody at a doorstep that the
      register is down when in fact they simply need to sign in again.
    */
    if (response.status === 401) {
      // Read to the end, so the retrieval span ends when the reply was fully received.
      try {
        await response.text();
      } catch {
        // An unreadable body changes nothing about the outcome.
      }
      return { kind: "signed_out", message: SIGNED_OUT };
    }

    /*
      Two non-2xx statuses carry a real resolution body and must be parsed
      rather than treated as a transport failure.

        * 403 — `{ result: "unauthorized" }`.
        * 429 — `{ result: "rate_limited", retryAfterSeconds }`.

      The 429 case was reaching the scan screen as "Server error — The server
      responded with 429." while `ScanScreen` carried a purpose-built
      `case "rate_limited"` rendering "Wait N seconds and try again" that
      nothing could ever reach. So the one outcome the sliding-window limiter
      was added to make producible was, on this device, unreachable — and it
      told somebody at a doorstep the register was down, for a self-inflicted
      condition that resolves itself and arrives with a `Retry-After` saying
      exactly when.

      HANDOFF records `rate_limited` having been "modelled in five places and
      producible by nothing". This was the mirror image: produced by the
      server and unreachable in the client.
    */
    if (!response.ok && response.status !== 403 && response.status !== 429) {
      let message = `The server responded with ${response.status}.`;
      try {
        const body = (await response.json()) as { message?: string };
        if (body?.message) message = body.message;
      } catch {
        // Non-JSON error body; keep the generic message.
      }
      return { kind: "server_error", status: response.status, message };
    }

    const resolution = (await response.json()) as ScanResolution;
    return { kind: "resolved", resolution };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      kind: "offline",
      message: aborted
        ? "The server did not respond in time. Check you are on the same network."
        : "Could not reach the server. Check the address and that you are on the same Wi-Fi.",
    };
  } finally {
    options.timing?.end(splitOf(served));
    clearTimeout(timeout);
  }
}

/**
 * Find a pet to assign a blank tag to.
 *
 * Requires `manage_tags`, checked by the server. This returns owner names, so
 * it is the register's front door rather than an innocuous lookup — field
 * personnel have a different one, which is scanning a collar and getting a
 * single animal with no contact details.
 */
export async function searchPets(
  options: RequestIdentity,
): Promise<
  | { kind: "results"; pets: DeviceTaggablePet[] }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
>;
export async function searchPets(
  query: string | undefined,
  options: RequestIdentity,
): Promise<
  | { kind: "results"; pets: DeviceTaggablePet[] }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
>;
export async function searchPets(
  queryOrOptions: string | undefined | RequestIdentity,
  maybeOptions?: RequestIdentity,
): Promise<
  | { kind: "results"; pets: DeviceTaggablePet[] }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
> {
  const query =
    typeof queryOrOptions === "object" && queryOrOptions !== null ? undefined : queryOrOptions;
  const options =
    typeof queryOrOptions === "object" && queryOrOptions !== null ? queryOrOptions : maybeOptions!;
  const trimmed = query?.trim() ?? "";

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

  try {
    const base = `${options.baseUrl.replace(/\/$/, "")}${PETS_SEARCH_PATH}`;
    const url = trimmed ? `${base}?q=${encodeURIComponent(trimmed)}` : base;
    const response = await fetch(url, {
      headers: identityHeaders(options),
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        kind: "refused",
        message: await problemMessage(response, "That search was refused."),
      };
    }

    const body = (await response.json()) as { results: DeviceTaggablePet[] };
    return { kind: "results", pets: body.results ?? [] };
  } catch {
    return { kind: "offline", message: "Could not reach the server." };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Issue a tag for a pet.
 *
 * The response carries the ONLY copy of the plaintext payload. It is not
 * stored anywhere on the device and cannot be fetched again — if it is lost
 * between here and the tag, the tag must be deactivated and another issued.
 */
export async function issueTagForPet(
  petId: string,
  options: RequestIdentity,
): Promise<
  | { kind: "issued"; issued: DeviceTagIssued }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

  try {
    const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}${TAGS_ISSUE_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...identityHeaders(options) },
      body: JSON.stringify({ petId }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        kind: "refused",
        message: await problemMessage(response, "That tag could not be issued."),
      };
    }

    return { kind: "issued", issued: (await response.json()) as DeviceTagIssued };
  } catch {
    return { kind: "offline", message: "Could not reach the server." };
  } finally {
    clearTimeout(timeout);
  }
}

/** The server's own message when it sent one, else a caller-supplied fallback. */
/**
 * What a read of the register can come back as.
 *
 * Three outcomes, not two, and `offline` is the one that earns its place: a
 * field app spends real time with no connection, and a screen that renders
 * "could not load" identically for "you are in a dead spot" and "the server
 * refused you" sends somebody to the Settings tab to re-enter a password that
 * was never the problem.
 */
export type BrowseResult<T> =
  | { kind: "ok"; data: T }
  /** `status` when the server answered: a 403 and a 500 are both refusals, and mean different things. */
  | { kind: "refused"; message: string; status?: number }
  | { kind: "offline"; message: string };

/**
 * One GET against the register, with the identity and timeout every read
 * shares.
 *
 * The four browse endpoints differ only in their path and their query, so they
 * share this rather than each repeating the abort wiring — the version of this
 * file before the browse tabs had that wiring written out three times, and the
 * third copy had already drifted to a different timeout.
 */
async function readJson<T>(
  path: string,
  query: Record<string, string | number | undefined>,
  options: RequestIdentity,
  refusalFallback: string,
): Promise<BrowseResult<T>> {
  /*
    One more try when the first one TIMED OUT, never when it failed fast.

    Found on the phone: after the server has been idle, its first answer can
    take longer than the timeout while it wakes, so the first tap on an online
    screen said "No connection" and the second worked. A GET is safe to repeat,
    and the second attempt meets a server that is awake. A phone with no signal
    fails at once rather than timing out, so it still falls back to the saved
    copy without waiting twice.
  */
  const first = await readJsonOnce<T>(path, query, options, refusalFallback);
  if (!first.timedOut) return first.result;
  return (await readJsonOnce<T>(path, query, options, refusalFallback)).result;
}

async function readJsonOnce<T>(
  path: string,
  query: Record<string, string | number | undefined>,
  options: RequestIdentity,
  refusalFallback: string,
): Promise<{ result: BrowseResult<T>; timedOut: boolean }> {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? 8000);
  let served: Response | undefined;

  try {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== "") search.set(key, String(value));
    }

    const qs = search.toString();
    const url = `${options.baseUrl.replace(/\/$/, "")}${path}${qs ? `?${qs}` : ""}`;

    options.timing?.start();
    const response = await fetch(url, {
      headers: identityHeaders(options),
      signal: controller.signal,
    });
    served = response;

    if (!response.ok) {
      return {
        result: {
          kind: "refused",
          message: await problemMessage(response, refusalFallback),
          status: response.status,
        },
        timedOut: false,
      };
    }

    return { result: { kind: "ok", data: (await response.json()) as T }, timedOut: false };
  } catch {
    return { result: { kind: "offline", message: "Could not reach the server." }, timedOut };
  } finally {
    // After the body has been read: received means received, not "headers arrived".
    options.timing?.end(splitOf(served));
    clearTimeout(timeout);
  }
}

/** The dashboard's numbers; `year` picks the registrations card's year. */
export async function fetchSummary(
  options: RequestIdentity,
  year?: number,
): Promise<BrowseResult<DeviceRegisterCounts>> {
  return readJson(SUMMARY_PATH, { year }, options, "The register summary was refused.");
}

/** One page of households, or the 10 most recent suggestions when `suggest` is set. */
export async function fetchOwners(
  query: {
    q?: string;
    status?: string;
    page?: number;
    barangay?: string;
    suggest?: boolean | "1";
  },
  options: RequestIdentity,
): Promise<BrowseResult<DeviceBrowsePage<DeviceOwnerSummary>>> {
  const { suggest, ...rest } = query;
  return readJson(
    OWNERS_SEARCH_PATH,
    { ...rest, suggest: suggest === true || suggest === "1" ? "1" : undefined },
    options,
    "That list was refused.",
  );
}

/** One page of animals. */
export async function fetchPets(
  query: { q?: string; species?: string; status?: string; page?: number; barangay?: string },
  options: RequestIdentity,
): Promise<BrowseResult<DeviceBrowsePage<DevicePetSummary>>> {
  return readJson(PETS_LIST_PATH, query, options, "That list was refused.");
}

/**
 * Every household, animal and tag digest this account may see, for the
 * phone's offline copy (offline-register.ts). Parsed by the caller.
 */
export async function fetchOfflineRegister(
  options: RequestIdentity,
  part = 1,
  snapshotId?: string,
): Promise<BrowseResult<unknown>> {
  return readJson(
    OFFLINE_REGISTER_PATH,
    { part, snapshotId, includeCreatedAt: 1 },
    { ...options, timeoutMs: options.timeoutMs ?? 30_000 },
    "The office refused the offline register.",
  );
}

/** One animal's record, as its row opens it. */
export async function fetchPet(
  id: string,
  options: RequestIdentity,
): Promise<BrowseResult<DevicePetDetail>> {
  return readJson(
    `${PET_DETAIL_PATH}/${encodeURIComponent(id)}`,
    {},
    options,
    "That record was refused.",
  );
}

/** One household's record, with its animals. */
export async function fetchOwner(
  id: string,
  options: RequestIdentity,
): Promise<BrowseResult<DeviceOwnerDetail>> {
  return readJson(
    `${OWNER_DETAIL_PATH}/${encodeURIComponent(id)}`,
    {},
    options,
    "That record was refused.",
  );
}

/**
 * Everything put away, with what it takes to bring it back.
 *
 * The app can archive a record, and an archived record leaves every list it
 * can search — so this is what keeps archiving from being one-way on a phone.
 */
export async function fetchArchive(
  options: RequestIdentity,
  /** Each section's page; the server sends one page of each, with `pagination`. */
  pages: { ownersPage?: number; petsPage?: number; tagsPage?: number } = {},
): Promise<BrowseResult<DeviceArchivePage>> {
  return readJson(ARCHIVE_PATH, pages, options, "The archive was refused.");
}

/** The archive; `pagination` is missing from a server that predates paging. */
export type DeviceArchivePage = DeviceArchive & {
  pagination?: { owners: PageMeta; pets: PageMeta; tags: PageMeta };
};

/** Animals overdue or due soon, optionally for one barangay. Any signed-in role. */
export async function fetchDue(
  barangayId: string | undefined,
  options: RequestIdentity,
  /** One page of rows; `overdue` and `dueSoon` still count the whole list. */
  page?: number,
): Promise<BrowseResult<DeviceDueList & Partial<PageMeta>>> {
  return readJson(
    VACCINATIONS_DUE_PATH,
    { barangay: barangayId, page },
    options,
    "The due list was refused.",
  );
}

/**
 * Households already in the register whose name is close to one being typed.
 *
 * Asked before a capture is queued, when there is signal. Offline it simply
 * cannot ask, and the capture goes ahead — a duplicate is a nuisance to merge,
 * a household that could not be registered at the gate is a lost record.
 */
export async function fetchSimilarOwners(
  firstName: string,
  lastName: string,
  options: RequestIdentity,
  /** A household's own id, when its record asks about itself. */
  excludeId?: string,
): Promise<BrowseResult<{ rows: DeviceSimilarOwner[] }>> {
  return readJson(
    OWNERS_SIMILAR_PATH,
    { first: firstName, last: lastName, exclude: excludeId },
    { ...options, timeoutMs: 4000 },
    "The duplicate check was refused.",
  );
}

/** Blank tags waiting to be linked. Needs `manage_tags`, checked by the server. */
export async function fetchStockTags(
  options: RequestIdentity,
  /** One page of stock; without it, the whole list (the offline copy needs all of it). */
  page?: number,
): Promise<
  BrowseResult<{ rows: DeviceTagSummary[] } & Partial<PageMeta> & { readyCount?: number }>
> {
  return readJson(TAGS_STOCK_PATH, { page }, options, "Tag storage was refused.");
}

/**
 * Household points inside a viewport, for the map.
 *
 * This calls the SAME endpoint the web map does — bounds and all — rather than
 * a device-shaped copy of it. That endpoint checks `view_aggregate_map` and
 * `view_exact_location` separately and refuses an unbounded request, and those
 * three properties are the only thing standing between a signed-in phone and
 * every household's coordinates. A second door onto the same data would have
 * to re-implement all three correctly, forever.
 */
export interface HouseholdFilters {
  barangayId?: string;
  species?: string;
  vaccination?: string;
}

export async function fetchHouseholds(
  bounds: { west: number; south: number; east: number; north: number },
  options: RequestIdentity,
  filters: HouseholdFilters = {},
): Promise<BrowseResult<{ type: string; features: unknown[] }>> {
  return readJson(
    "/api/map/households",
    // The same four the console's map sends; empty values are dropped by readJson.
    { ...bounds, ...filters },
    options,
    "You do not have access to the household map.",
  );
}

/** The pilot's barangay outlines. Shapes only — no household data. */
export async function fetchBarangays(
  options: RequestIdentity,
): Promise<BrowseResult<{ type: string; features: unknown[] }>> {
  return readJson("/api/map/barangays", {}, options, "The barangay outlines were refused.");
}

/** The barangay list for the registration form. Names and ids only. */
export async function fetchBarangayList(
  options: RequestIdentity,
): Promise<BrowseResult<{ rows: { id: string; name: string }[] }>> {
  return readJson("/api/barangays", {}, options, "The barangay list was refused.");
}

export interface VaccinationFields {
  vaccineName: string;
  dateAdministered: string;
  nextDueDate: string;
  dose: string;
  manufacturer: string;
  batchLot: string;
  administeredBy: string;
  facility: string;
  notes: string;
}

/**
 * Record a vaccination against a pet. Online only: a clinical record is
 * checked and audited by the server as it is written.
 */
export async function recordVaccination(
  petId: string,
  fields: VaccinationFields,
  options: RequestIdentity,
): Promise<
  | { kind: "recorded"; message: string }
  | { kind: "invalid"; message: string; fieldErrors: Record<string, string[]> }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 10000);
  let served: Response | undefined;

  try {
    options.timing?.start();
    const response = await fetch(
      `${options.baseUrl.replace(/\/$/, "")}/api/pets/${encodeURIComponent(petId)}/vaccinations`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...identityHeaders(options) },
        body: JSON.stringify(fields),
        signal: controller.signal,
      },
    );

    served = response;
    if (response.status === 400) {
      const body = (await response.json().catch(() => ({}))) as {
        message?: string;
        fieldErrors?: Record<string, string[]>;
      };
      return {
        kind: "invalid",
        message: body.message ?? "Check the highlighted fields.",
        fieldErrors: body.fieldErrors ?? {},
      };
    }

    if (!response.ok) {
      return {
        kind: "refused",
        message: await problemMessage(response, "That vaccination could not be recorded."),
      };
    }

    const body = (await response.json()) as { message?: string };
    return { kind: "recorded", message: body.message ?? "Vaccination recorded." };
  } catch {
    return {
      kind: "offline",
      message: "Recording a vaccination needs a connection. Try again when there is signal.",
    };
  } finally {
    options.timing?.end(splitOf(served));
    clearTimeout(timeout);
  }
}

/**
 * One household's point, for "Show on the map".
 *
 * Asked by owner id; the server resolves the coordinates through its
 * entitlement-checked read and answers every refusal the same way.
 */
export async function fetchHouseholdLocation(
  ownerId: string,
  options: RequestIdentity,
): Promise<BrowseResult<{ longitude: number; latitude: number }>> {
  return readJson(
    `/api/owners/${encodeURIComponent(ownerId)}/location`,
    {},
    options,
    "That household has no location you can be shown.",
  );
}

async function problemMessage(response: Response, fallback: string): Promise<string> {
  /*
    A lapsed session gets the shared sentence rather than the server's.

    `searchPets` and `issueTagForPet` both surface whatever the server said, so
    without this a revoked session reads as "That search was refused: No
    session." — which describes neither what happened nor what to do about it.
    Checked before the body is read, because the status is the reliable part:
    every 401 from these endpoints means the same thing regardless of wording.
  */
  if (response.status === 401) return SIGNED_OUT;

  try {
    const body = (await response.json()) as { message?: string };
    return body?.message ?? fallback;
  } catch {
    return fallback;
  }
}

/** What the server returns when a blank tag is numbered as stock. */
export interface StockTagIssued {
  tagId: string;
  label: string | null;
  payload: string;
}

/**
 * Number a blank tag as stock: an ID and a payload to write, with no animal.
 *
 * The payload is returned once and stored only as a hash. If it is lost before
 * it reaches a chip, the tag must be deactivated and another issued.
 */
export async function issueStockTag(
  options: RequestIdentity,
): Promise<
  | { kind: "issued"; issued: StockTagIssued }
  | { kind: "refused"; message: string; status?: number }
  | { kind: "offline"; message: string }
> {
  return postJson("/api/tags/stock", {}, options, "That tag could not be numbered.", (body) => ({
    kind: "issued" as const,
    issued: body as unknown as StockTagIssued,
  }));
}

/** Change the ID printed on a tag. The chip is not touched. */
export async function renameTagId(
  tagId: string,
  label: string,
  options: RequestIdentity,
): Promise<
  | { kind: "renamed"; label: string; message: string }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
> {
  return postJson(
    `/api/tags/${encodeURIComponent(tagId)}/label`,
    { label },
    options,
    "That ID could not be changed.",
    (body) => ({
      kind: "renamed" as const,
      label: String((body as { label?: string }).label ?? label),
      message: String((body as { message?: string }).message ?? "ID changed."),
    }),
    "PATCH",
  );
}

/**
 * Confirm a stock tag by the payload just READ back from it, optionally
 * linking the animal chosen while writing. This is what makes a tag active.
 */
export async function confirmWrittenTag(
  payload: string,
  options: RequestIdentity,
  petId?: string,
): Promise<
  | { kind: "confirmed"; message: string; label: string | null; linked: boolean }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
> {
  return postJson(
    "/api/tags/confirm",
    petId ? { payload, petId } : { payload },
    options,
    "That tag could not be confirmed.",
    (body) => ({
      kind: "confirmed" as const,
      message: String((body as { message?: string }).message ?? "Confirmed."),
      label: ((body as { label?: string | null }).label ?? null) as string | null,
      linked: Boolean((body as { linked?: boolean }).linked),
    }),
  );
}

/**
 * One write against the register.
 *
 * The three tag operations above differ only in path, body and what they make
 * of a success, so they share this rather than repeating the abort wiring and
 * the refused/offline split three times.
 */
async function postJson<T>(
  path: string,
  body: unknown,
  options: RequestIdentity,
  refusalFallback: string,
  ok: (body: unknown) => T,
  method: "POST" | "PATCH" = "POST",
): Promise<
  T | { kind: "refused"; message: string; status?: number } | { kind: "offline"; message: string }
> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 10000);

  try {
    const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...identityHeaders(options) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        kind: "refused",
        message: await problemMessage(response, refusalFallback),
        status: response.status,
      };
    }

    return ok(await response.json());
  } catch {
    return { kind: "offline", message: "Could not reach the server." };
  } finally {
    clearTimeout(timeout);
  }
}

export function uploadSyncLogBatch(entries: SyncLogEntry[], options: RequestIdentity) {
  return postJson(
    SYNC_LOG_PATH,
    { entries },
    options,
    "The office could not store the sync logs.",
    (body) => {
      const parsed = syncLogUploadResponseSchema.safeParse(body);
      if (!parsed.success || parsed.data.received !== entries.length) {
        return {
          kind: "refused" as const,
          message: "The office did not confirm the sync log upload.",
        };
      }
      return { kind: "ok" as const };
    },
  );
}

/**
 * Register a blank tag numbered on this phone while it had no signal.
 *
 * The server keeps `proposedLabel` if no tag has it; if another phone synced
 * it first, this tag is given the next free number and `renumbered` says so.
 * Safe to send again: the same `operationId` and chip return the same tag.
 */
export async function registerOfflineTag(
  input: { operationId: string; payload: string; proposedLabel: string; confirmed: boolean },
  options: RequestIdentity,
): Promise<
  | {
      kind: "registered";
      tagId: string;
      label: string;
      renumbered: boolean;
      /** As stored: `active` once the server has the read-back. */
      status: "issued" | "active";
      message: string;
    }
  | { kind: "refused"; message: string; status?: number }
  | { kind: "offline"; message: string }
> {
  return postJson(
    "/api/tags/stock/offline",
    input,
    options,
    "That tag could not be registered.",
    (body) => {
      const b = body as {
        tagId?: string;
        label?: string;
        renumbered?: boolean;
        status?: string;
        message?: string;
      };
      return {
        kind: "registered" as const,
        tagId: String(b.tagId ?? ""),
        label: String(b.label ?? input.proposedLabel),
        renumbered: Boolean(b.renumbered),
        status: b.status === "active" ? ("active" as const) : ("issued" as const),
        message: String(b.message ?? ""),
      };
    },
  );
}

/** Link a stock tag to an animal by the ID printed on it. */
export async function linkTagToPet(
  petId: string,
  label: string,
  options: RequestIdentity,
): Promise<
  | { kind: "linked"; label: string; message: string }
  | { kind: "refused"; message: string; status?: number }
  | { kind: "offline"; message: string }
> {
  return postJson(
    `/api/pets/${encodeURIComponent(petId)}/tag`,
    { label },
    options,
    "That tag could not be linked.",
    (body) => ({
      kind: "linked" as const,
      label: String((body as { label?: string }).label ?? label),
      message: String((body as { message?: string }).message ?? "Tag linked."),
    }),
  );
}

/** The fields an animal's record holds, as its edit form sends them back. */
export interface PetEditFields {
  ownerId: string;
  name: string;
  species: string;
  breed: string;
  sex: string;
  color: string;
  birthDate: string;
  distinguishingMarks: string;
}

/** The fields a household's record holds, as its edit form sends them back. */
export interface OwnerEditFields {
  firstName: string;
  middleName: string;
  lastName: string;
  contactNumber: string;
  email: string;
  addressLine: string;
  barangayId: string;
}

/** What a write that can be refused field by field answers with. */
export type WriteResult =
  | { kind: "saved"; message: string }
  | { kind: "invalid"; message: string; fieldErrors: Record<string, string[]> }
  | { kind: "conflict"; message: string }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string };

/**
 * Amend an animal's record.
 *
 * `baseVersion` is the version the form opened on. The server refuses a write
 * against a newer one, so two people editing the same animal cannot overwrite
 * each other in silence.
 */
export async function updatePetRecord(
  petId: string,
  fields: PetEditFields,
  baseVersion: number,
  options: RequestIdentity,
): Promise<WriteResult> {
  return writeJson(
    `/api/pets/${encodeURIComponent(petId)}/update`,
    { ...fields, baseVersion },
    options,
    "That change could not be saved.",
  );
}

/** Amend a household's record. See `updatePetRecord` for the version rule. */
export async function updateOwnerRecord(
  ownerId: string,
  fields: OwnerEditFields,
  baseVersion: number,
  options: RequestIdentity,
): Promise<WriteResult> {
  return writeJson(
    `/api/owners/${encodeURIComponent(ownerId)}/update`,
    { ...fields, baseVersion },
    options,
    "That change could not be saved.",
  );
}

/** Archive an animal, or restore one. Archiving needs a reason. */
export async function setPetArchived(
  petId: string,
  archived: boolean,
  reason: string,
  options: RequestIdentity,
): Promise<WriteResult> {
  return writeJson(
    `/api/pets/${encodeURIComponent(petId)}/archive`,
    { archived, reason },
    options,
    "That record could not be archived.",
  );
}

/** Archive a household, or restore one. A household with live animals is refused. */
export async function setOwnerArchived(
  ownerId: string,
  archived: boolean,
  reason: string,
  options: RequestIdentity,
): Promise<WriteResult> {
  return writeJson(
    `/api/owners/${encodeURIComponent(ownerId)}/archive`,
    { archived, reason },
    options,
    "That record could not be archived.",
  );
}

/**
 * Correct a vaccination: the original is archived with the reason and a
 * replacement written, in one operation. Nothing is edited in place.
 */
export async function correctVaccinationRecord(
  vaccinationId: string,
  fields: VaccinationFields & { reason: string },
  options: RequestIdentity,
): Promise<WriteResult> {
  return writeJson(
    `/api/vaccinations/${encodeURIComponent(vaccinationId)}/correction`,
    fields,
    options,
    "That correction could not be saved.",
  );
}

/**
 * What may be done to a tag, as the console's tag maintenance does it.
 *
 * `release_unwritten` gives back the number of a reservation this phone made
 * and never sent to a chip. A server older than it answers 400, and the caller
 * falls back to `remove`, which keeps the number.
 */
export type TagAction =
  | "replace"
  | "replace_from_storage"
  | "deactivate"
  | "remove"
  | "release_unwritten"
  | "restore"
  | "verify";

/**
 * Replace, deactivate, remove, restore or verify a tag.
 *
 * `replace` answers with a new payload to write and then verify — the only
 * action that hands back a secret, and it does so exactly once.
 */
export async function actOnTag(
  tagId: string,
  action: TagAction,
  details: { reason?: string; storageId?: string; payload?: string },
  options: RequestIdentity,
): Promise<
  | { kind: "done"; message: string; issued?: StockTagIssued }
  | { kind: "refused"; message: string; status?: number }
  | { kind: "offline"; message: string }
> {
  return postJson(
    `/api/tags/${encodeURIComponent(tagId)}/action`,
    { action, ...details },
    options,
    "That tag could not be changed.",
    (body) => {
      const b = body as {
        message?: string;
        payload?: string;
        tagId?: string;
        label?: string | null;
      };
      return {
        kind: "done" as const,
        message: String(b.message ?? "Done."),
        issued: b.payload
          ? { tagId: String(b.tagId ?? tagId), label: b.label ?? null, payload: b.payload }
          : undefined,
      };
    },
  );
}

/**
 * Change your own password. Signs out this account on other devices. The
 * current password is required: the server will not take a session alone as
 * proof of who is holding the phone.
 */
export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string,
  confirmPassword: string,
  options: RequestIdentity,
): Promise<WriteResult> {
  return writeJson(
    "/api/account/password",
    { currentPassword, newPassword, confirmPassword },
    options,
    "That password could not be set.",
  );
}

/**
 * One write whose refusal may be per field, stale, or flat.
 *
 * The four outcomes are kept apart because the screens answer them
 * differently: field errors go next to the fields, a conflict says to look at
 * the record again, a refusal is the server's sentence, and offline means try
 * later rather than fix anything.
 */
async function writeJson(
  path: string,
  body: unknown,
  options: RequestIdentity,
  refusalFallback: string,
): Promise<WriteResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 10000);
  let served: Response | undefined;

  try {
    options.timing?.start();
    const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...identityHeaders(options) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    served = response;

    if (response.ok) {
      const parsed = (await response.json().catch(() => ({}))) as { message?: string };
      return { kind: "saved", message: String(parsed.message ?? "Saved.") };
    }

    const parsed = (await response.json().catch(() => ({}))) as {
      message?: string;
      fieldErrors?: Record<string, string[]>;
    };

    if (response.status === 400 && parsed.fieldErrors) {
      return {
        kind: "invalid",
        message: String(parsed.message ?? "Check the highlighted fields."),
        fieldErrors: parsed.fieldErrors,
      };
    }

    if (response.status === 409) {
      return {
        kind: "conflict",
        message: String(
          parsed.message ?? "Someone else changed this record while you were editing.",
        ),
      };
    }

    return { kind: "refused", message: String(parsed.message ?? refusalFallback) };
  } catch {
    return {
      kind: "offline",
      message: "Could not reach the server. Try again when there is signal.",
    };
  } finally {
    options.timing?.end(splitOf(served));
    clearTimeout(timeout);
  }
}

/** The console's Scan & audit log. `view_audit_log`, checked by the server. */
export async function fetchAudit(
  options: RequestIdentity,
  /** Each section's page; the server sends one page of each, with `pagination`. */
  pages: { eventsPage?: number; scansPage?: number } = {},
): Promise<BrowseResult<DeviceAuditPage>> {
  return readJson(AUDIT_PATH, pages, options, "The audit log was refused.");
}

/** The audit log; `pagination` is missing from a server that predates paging. */
export type DeviceAuditPage = DeviceAuditLog & {
  pagination?: { events: PageMeta; scans: PageMeta };
};

/** Staff, exceptions and devices, for staff administration. `manage_users`. */
export async function fetchUserAdmin(
  options: RequestIdentity,
  /** One page of staff; without it, everyone. */
  page?: number,
): Promise<BrowseResult<DeviceUserAdmin & Partial<PageMeta>>> {
  return readJson(USERS_PATH, { page }, options, "Staff administration was refused.");
}

export type UserActionResult =
  | { kind: "done"; message: string; oneTimeSecret?: { label: string; value: string } }
  | { kind: "invalid"; message: string; fieldErrors: Record<string, string[]> }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string };

/**
 * One staff administration action, through the server's shared rules — the
 * same functions the console's forms call, self-lockout guards included.
 *
 * A created account or a reset password comes back once as `oneTimeSecret`.
 * It is shown and dropped; nothing here keeps it.
 */
export async function userAction(
  action: DeviceUserAction,
  fields: Record<string, string | boolean>,
  options: RequestIdentity,
): Promise<UserActionResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
  try {
    const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}${USERS_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...identityHeaders(options) },
      body: JSON.stringify({ action, ...fields }),
      signal: controller.signal,
    });
    const body = (await response.json().catch(() => ({}))) as {
      message?: string;
      fieldErrors?: Record<string, string[]>;
      oneTimeSecret?: { label: string; value: string };
    };
    if (response.ok) {
      return {
        kind: "done",
        message: String(body.message ?? "Done."),
        oneTimeSecret: body.oneTimeSecret,
      };
    }
    if (response.status === 400 && body.fieldErrors) {
      return {
        kind: "invalid",
        message: String(body.message ?? "Check the highlighted fields."),
        fieldErrors: body.fieldErrors,
      };
    }
    return { kind: "refused", message: String(body.message ?? "That change was refused.") };
  } catch {
    return {
      kind: "offline",
      message: "Could not reach the server. Try again when there is signal.",
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * One CSV report, as text — the same export the console downloads, and audited
 * by the server the same way. `export_reports`.
 */
/** Which slice an export covers. Empty means all. See the route's filters. */
export interface ReportFilterInput {
  barangay?: string;
  year?: number;
  month?: number;
}

export async function downloadReport(
  kind: string,
  options: RequestIdentity,
  filters: ReportFilterInput = {},
): Promise<
  | { kind: "ok"; csv: string; filename: string }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 30000);
  try {
    const query = new URLSearchParams();
    if (filters.barangay) query.set("barangay", filters.barangay);
    if (filters.year) query.set("year", String(filters.year));
    if (filters.month) query.set("month", String(filters.month));
    const text = query.toString();
    const suffix = text ? `?${text}` : "";
    const response = await fetch(
      `${options.baseUrl.replace(/\/$/, "")}/api/reports/${encodeURIComponent(kind)}${suffix}`,
      { headers: identityHeaders(options), signal: controller.signal },
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      return { kind: "refused", message: String(body.message ?? "That report was refused.") };
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    const named = /filename="([^"]+)"/.exec(disposition)?.[1];
    return { kind: "ok", csv: await response.text(), filename: named ?? `identipet-${kind}.csv` };
  } catch {
    return {
      kind: "offline",
      message: "Could not reach the server. Try again when there is signal.",
    };
  } finally {
    clearTimeout(timeout);
  }
}

/** Where a pet's photograph is read from. The route checks the caller per read. */
export function photoUrl(baseUrl: string, photoId: string): string {
  return `${baseUrl.replace(/\/$/, "")}/api/photos/${encodeURIComponent(photoId)}`;
}

/** Remove an animal's photograph. `edit_verified_records`, as on the console. */
export async function removePetPhoto(
  petId: string,
  options: RequestIdentity,
): Promise<
  | { kind: "done"; message: string }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
  try {
    const response = await fetch(
      `${options.baseUrl.replace(/\/$/, "")}/api/pets/${encodeURIComponent(petId)}/photo`,
      { method: "DELETE", headers: identityHeaders(options), signal: controller.signal },
    );
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    return response.ok
      ? { kind: "done", message: String(body.message ?? "Photograph removed.") }
      : {
          kind: "refused",
          message: String(body.message ?? "The photograph could not be removed."),
        };
  } catch {
    return {
      kind: "offline",
      message: "Could not reach the server. Try again when there is signal.",
    };
  } finally {
    clearTimeout(timeout);
  }
}
