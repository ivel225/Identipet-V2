import { looksLikeTagLabel, parseTagLabel, type ScanResolution } from "@identipet/domain";

const PREFIX = "identipet.recent.v1:";
const LIMIT = 8;
export const RECENT_ACTIVITY_EVENT = "identipet:recent-activity";
export const SIGN_OUT_CHANNEL = "identipet:recent-activity-sign-out";
const OUTCOMES = {
  known: "known",
  unknown: "no such tag",
  inactive: "inactive",
  unauthorized: "signed out",
  malformed: "not a tag ID",
  rate_limited: "rate limited",
  unassigned: "in storage",
  offline: "no connection",
  server_error: "server error",
} satisfies Record<ScanResolution["result"] | "offline" | "server_error", string>;

export interface RecentLookup {
  label: string | null;
  at: number;
  result: keyof typeof OUTCOMES;
}

export function normaliseTypedTagLabel(raw: string): string | null {
  const input = raw.trim();
  const digits = /^cdo[-\s]?(\d{1,6})$/i.exec(input)?.[1];
  const candidate = /^\d{1,6}$/.test(input)
    ? `CDO-${input.padStart(6, "0")}`
    : digits
      ? `CDO-${digits}`
      : input;
  if (!looksLikeTagLabel(candidate)) return null;
  const parsed = parseTagLabel(candidate);
  return parsed.ok ? parsed.label : null;
}

function safePrintedLabel(raw: unknown): string | null {
  // The tag resolver may return a human label. Allow those, but never take a
  // token-looking value, even when reading a previously persisted entry.
  if (typeof raw !== "string" || /identipet:|[\da-f]{32}/i.test(raw)) return null;
  const parsed = parseTagLabel(raw);
  return parsed.ok ? parsed.label : null;
}

function safeQuery(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const term = raw.trim();
  if (!term || term.length > 200 || /identipet:|[\da-f]{32}/i.test(term)) return null;
  return term;
}

export type ActivityKind = "search" | "lookup";

function key(kind: ActivityKind, profileId: string): string {
  return `${PREFIX}${kind}:${profileId}`;
}

export function activitySnapshot(storage: Storage, kind: ActivityKind, profileId: string): string {
  try {
    return storage.getItem(key(kind, profileId)) ?? "[]";
  } catch {
    return "[]";
  }
}

function readEntries(snapshot: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(snapshot);
    return Array.isArray(parsed) ? parsed.slice(0, LIMIT) : [];
  } catch {
    return [];
  }
}

export function readRecentSearches(snapshot: string): string[] {
  return readEntries(snapshot).flatMap((entry) => safeQuery(entry) ?? []);
}

export function readRecentLookups(snapshot: string): RecentLookup[] {
  return readEntries(snapshot).flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const { label, at, result } = entry as Partial<RecentLookup>;
    if (
      typeof at !== "number" ||
      !Number.isSafeInteger(at) ||
      at < 0 ||
      at > 8.64e15 ||
      typeof result !== "string" ||
      !Object.hasOwn(OUTCOMES, result)
    )
      return [];
    return [{ label: safePrintedLabel(label), at, result }];
  });
}

function save(storage: Storage, kind: ActivityKind, profileId: string, values: unknown[]) {
  try {
    storage.setItem(key(kind, profileId), JSON.stringify(values.slice(0, LIMIT)));
  } catch {
    // Site storage may be unavailable. The search and scan still work.
  }
}

export function rememberSearch(storage: Storage, profileId: string, raw: string) {
  const term = safeQuery(raw);
  if (!term) return;
  const prior = readRecentSearches(activitySnapshot(storage, "search", profileId));
  save(storage, "search", profileId, [
    term,
    ...prior.filter((entry) => entry.toLowerCase() !== term.toLowerCase()),
  ]);
}

export function rememberLookup(
  storage: Storage,
  profileId: string,
  source: "typed" | "nfc",
  typedLabel: string | null,
  resolution: ScanResolution | { result: "offline" | "server_error" },
  at = Date.now(),
) {
  const label =
    source === "typed"
      ? normaliseTypedTagLabel(typedLabel ?? "")
      : resolution.result === "unassigned"
        ? safePrintedLabel(resolution.label)
        : null;
  if (source === "typed" && !label) return;
  if (!Object.hasOwn(OUTCOMES, resolution.result)) return;
  const prior = readRecentLookups(activitySnapshot(storage, "lookup", profileId));
  save(storage, "lookup", profileId, [
    { label, at, result: resolution.result },
    ...prior.filter(
      (entry) => entry.label !== label || (label === null && entry.result !== resolution.result),
    ),
  ]);
}

export function lookupOutcomeWord(result: RecentLookup["result"]): string {
  return OUTCOMES[result];
}

export function clearRecentActivity(
  storage: Storage,
  own?: { kind: ActivityKind; profileId: string },
) {
  try {
    if (own) {
      storage.removeItem(key(own.kind, own.profileId));
      return;
    }
    for (let index = storage.length - 1; index >= 0; index--) {
      const item = storage.key(index);
      if (item?.startsWith(PREFIX)) storage.removeItem(item);
    }
  } catch {
    // A storage error must not prevent sign-out.
  }
}
