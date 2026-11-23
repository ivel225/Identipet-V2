import { vaultRead, vaultWrite } from "./vault";
import type { StaffScope } from "./scope";

/**
 * What this person searched for and looked up on this phone, most recent first.
 *
 * Search terms can be names, so they are kept like the saved copies: sealed per
 * account and server (vault.ts), and wiped with them on sign-out or when
 * someone else signs in (record-cache.ts `wipeReadCopies` removes every vault
 * name that is not unsent work). Lookups keep the printed tag ID and the
 * outcome word only — never a tag's code.
 */

export type RecentKind = "search" | "lookup";

export interface RecentEntry {
  /** The search term, or the printed tag ID (or "NFC tag" for a read with no ID). */
  text: string;
  /** Epoch ms. */
  at: number;
  /** For a lookup: what it found, in one word or phrase. */
  outcome?: string;
}

export const MAX_RECENT_ENTRIES = 8;

/** What a collar tap is listed as when the server gave no printed ID for it. */
export const NFC_READ = "NFC tag";

/**
 * Two entries are the same when their text is. Collar taps without an ID all
 * share NFC_READ, so for those the outcome tells them apart.
 */
const sameEntry = (a: { text: string; outcome?: string }, b: { text: string; outcome?: string }) =>
  a.text.toLowerCase() === b.text.toLowerCase() &&
  (a.text !== NFC_READ || (a.outcome ?? "") === (b.outcome ?? ""));

const nameOf = (kind: RecentKind) => `recent.${kind}.v1`;

export async function recentEntries(
  scope: StaffScope | null,
  kind: RecentKind,
): Promise<RecentEntry[]> {
  if (!scope) return [];
  try {
    const read = await vaultRead<RecentEntry[]>(scope, nameOf(kind));
    return read.kind === "ok" && Array.isArray(read.value) ? read.value : [];
  } catch {
    return [];
  }
}

/** Remember one; the same text again moves to the top instead of repeating. */
export async function rememberRecent(
  scope: StaffScope | null,
  kind: RecentKind,
  entry: Omit<RecentEntry, "at"> & { at?: number },
): Promise<RecentEntry[]> {
  const text = entry.text.trim();
  // A tag's code is never kept, whichever box it was typed into.
  if (!scope || text === "" || looksLikeTagCode(text)) return recentEntries(scope, kind);
  const current = await recentEntries(scope, kind);
  const fresh: RecentEntry = {
    text,
    at: entry.at ?? Date.now(),
    ...(entry.outcome ? { outcome: entry.outcome } : {}),
  };
  const next = [fresh, ...current.filter((e) => !sameEntry(e, fresh))].slice(0, MAX_RECENT_ENTRIES);
  try {
    await vaultWrite(scope, nameOf(kind), next);
  } catch {
    // A history that could not be kept is a convenience lost, not an error.
  }
  return next;
}

export async function clearRecents(scope: StaffScope | null, kind: RecentKind): Promise<void> {
  if (!scope) return;
  try {
    await vaultWrite(scope, nameOf(kind), []);
  } catch {
    // Nothing to do.
  }
}

/**
 * A typed tag ID in the form it is printed. A bare number is padded: `123`
 * becomes `CDO-000123`. An ID typed with its prefix keeps its digits as typed
 * (`cdo 42` becomes `CDO-42`), so it never silently looks up a different
 * label. Anything else — a full code, another format — is returned as typed
 * (trimmed) for the server to judge. Same rule as the console.
 */
export function normaliseTagId(input: string): string {
  const raw = input.trim();
  if (/^\d{1,6}$/.test(raw)) return `CDO-${raw.padStart(6, "0")}`;
  const prefixed = /^cdo[-\s]?(\d{1,6})$/i.exec(raw);
  return prefixed ? `CDO-${prefixed[1]}` : raw;
}

/**
 * A tag's code, raw or with its `identipet:` prefix, anywhere in the text —
 * "found identipet:v1:…" pasted into Search is still a code. The console's
 * rule, character for character (apps/web recent-activity.ts).
 */
function looksLikeTagCode(value: string): boolean {
  return /identipet:|[\da-f]{32}/i.test(value);
}

/**
 * Whether a typed value is a printed tag ID (CDO-000123), safe to remember.
 * The box also takes a tag's full code, and a code is never stored.
 */
export function isPrintedId(value: string): boolean {
  const v = value.trim();
  if (looksLikeTagCode(v)) return false;
  return /^[A-Z0-9][A-Z0-9-]{0,31}$/i.test(v);
}
