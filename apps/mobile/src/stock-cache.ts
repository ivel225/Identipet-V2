import AsyncStorage from "@react-native-async-storage/async-storage";
import type { DeviceTagSummary } from "@identipet/domain";
import { fetchStockTags, type BrowseResult, type RequestIdentity } from "./api";
import { tagLinks } from "./tag-links";
import { currentLabel, localStockTags } from "./offline-tags";
import { normaliseDeployment } from "./scope";
import { sliceOfflinePage } from "./list-source";
import { pageMetaIn } from "./server-page";
import { serialise } from "./serial";

/**
 * A saved copy of Tag storage, so a collar tag can be chosen with no signal.
 *
 * Registering an animal works offline, and so does linking it to a tag from
 * storage — the link waits in the queue behind the animal (tag-links.ts). But
 * the list of tags to choose from came from the server each time the form
 * opened, so with no signal there was nothing to choose: the one place offline
 * registration was meant to cover tags, it could not.
 *
 * So every successful read of Tag storage is kept, and the registration form
 * falls back to it when the server cannot be reached. It is refreshed whenever
 * the phone is online: when the Tag storage screen or the registration form
 * opens, and after each sync (which runs when the app opens, when it comes back
 * to the foreground, and on a timer) — at most every few minutes from the sync,
 * since the list changes far less often than the queue drains, and at once
 * after a sync that linked a tag.
 *
 * Limits, and why each is enough:
 *
 *   * NOT ENCRYPTED, unlike the record cache. A row is a printed ID, a status
 *     and an issue date — no animal, no owner, no chip code. Nothing in it says
 *     whose a tag is.
 *   * PER PERSON AND SERVER. Wiped whenever the session starts or ends —
 *     signing in, signing out, or the server ending it — and ignored if it came
 *     from a different server. A request still in flight across that boundary
 *     is discarded when it lands (see `generation`), so the previous person's
 *     list cannot be written back after the wipe.
 *   * SEVEN DAYS. Older than that it is not offered; storage changes daily and
 *     a week-old list is more likely wrong than useful.
 *   * NOT THE AUTHORITY. Another phone may have linked a tag since this copy
 *     was saved. The queued link is checked by the server like any other, and
 *     a tag taken in the meantime is refused and shown in the Queue with the
 *     reason (tag-links.ts) — never linked twice, never overwritten.
 */

const STORE_KEY = "identipet.stock.v1";
const SEEN_LABELS_KEY = "identipet.stock.seen.v1";
const MAX_STORED_SEEN_LABELS = 5000;

interface SeenLabelsRecord {
  deployment: string;
  highestCdo: number;
  labels: string[];
}
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Background refreshes from the sync timer, at most this often. */
const REFRESH_EVERY_MS = 5 * 60 * 1000;

interface Snapshot {
  savedAt: number;
  baseUrl: string;
  rows: DeviceTagSummary[];
}

/**
 * Bumped by every wipe. A read that started before the wipe finishes after it,
 * and must not save its rows or change what the next person's refreshes do.
 */
let generation = 0;
let lastRefresh = 0;
let refused = false;

/** A refusal that is about permission, not a passing failure (a 429, a 500). */
function deniedAccess(result: BrowseResult<unknown>): boolean {
  return result.kind === "refused" && (result.status === 401 || result.status === 403);
}

function parseCdoSequence(label: string): number | null {
  const match = label.trim().match(/^CDO-(\d{6,})$/i);
  return match ? Number(match[1]) : null;
}

async function readSeenList(): Promise<SeenLabelsRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(SEEN_LABELS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SeenLabelsRecord[]) : [];
  } catch {
    return [];
  }
}

async function writeSeenList(records: SeenLabelsRecord[]): Promise<void> {
  try {
    await AsyncStorage.setItem(SEEN_LABELS_KEY, JSON.stringify(records));
  } catch {
    // Failing to record history never breaks online reads.
  }
}

const mutateSeen = serialise<SeenLabelsRecord>(readSeenList, writeSeenList);

/**
 * Remember printed tag labels ever seen from this server so a replaced or
 * expired stock snapshot cannot make offline numbering reuse an old number.
 * Never throws.
 */
export async function rememberSeenStockLabels(
  baseUrl: string,
  labels: readonly (string | null | undefined)[],
): Promise<void> {
  const cleaned = labels
    .map((label) => (typeof label === "string" ? label.trim().toUpperCase() : ""))
    .filter((label) => label.length > 0);
  if (cleaned.length === 0) return;

  const deployment = normaliseDeployment(baseUrl);
  await mutateSeen((records) => {
    const prev = records.find((item) => item.deployment === deployment);
    let highestCdo = typeof prev?.highestCdo === "number" ? prev.highestCdo : 0;
    const seen = new Set<string>(Array.isArray(prev?.labels) ? prev.labels : []);
    for (const label of cleaned) {
      const seq = parseCdoSequence(label);
      if (seq !== null && seq > highestCdo) highestCdo = seq;
      if (seen.has(label)) seen.delete(label);
      seen.add(label);
    }
    const ordered = [...seen];
    const trimmed =
      ordered.length > MAX_STORED_SEEN_LABELS
        ? ordered.slice(ordered.length - MAX_STORED_SEEN_LABELS)
        : ordered;
    if (prev) {
      prev.highestCdo = highestCdo;
      prev.labels = trimmed;
    } else {
      records.push({ deployment, highestCdo, labels: trimmed });
    }
  }).catch(() => undefined);
}

/**
 * All printed labels remembered for this deployment (plus the highest seen
 * CDO-# sequence so numbering never goes backwards even if old labels trim).
 */
export async function seenStockLabels(baseUrl: string): Promise<string[]> {
  const deployment = normaliseDeployment(baseUrl);
  const entry = (await readSeenList()).find((item) => item.deployment === deployment);
  if (!entry) return [];
  const out = new Set<string>(Array.isArray(entry.labels) ? entry.labels : []);
  if (typeof entry.highestCdo === "number" && entry.highestCdo > 0) {
    out.add(`CDO-${String(entry.highestCdo).padStart(6, "0")}`);
  }
  return [...out];
}

/** Keep a list just read from the server. Never throws. */
export async function keepStock(baseUrl: string, rows: DeviceTagSummary[]): Promise<void> {
  try {
    const snapshot: Snapshot = { savedAt: Date.now(), baseUrl, rows };
    await AsyncStorage.setItem(STORE_KEY, JSON.stringify(snapshot));
  } catch {
    // A copy that could not be kept is a convenience lost, not an error.
  }
  await rememberSeenStockLabels(
    baseUrl,
    rows.map((row) => row.label),
  );
}

/** The saved list for this server, if there is a fresh one. Never throws. */
export async function savedStock(
  baseUrl: string,
  now: number = Date.now(),
): Promise<{ rows: DeviceTagSummary[]; savedAt: number } | null> {
  try {
    const raw = await AsyncStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const snapshot = JSON.parse(raw) as Partial<Snapshot>;
    if (
      typeof snapshot.savedAt !== "number" ||
      snapshot.baseUrl !== baseUrl ||
      !Array.isArray(snapshot.rows) ||
      now - snapshot.savedAt >= MAX_AGE_MS
    ) {
      return null;
    }
    return { rows: snapshot.rows, savedAt: snapshot.savedAt };
  } catch {
    return null;
  }
}

/**
 * Read Tag storage from the server, keeping a copy of what comes back.
 *
 * A permission refusal drops the copy: this account may no longer manage tags,
 * and a list it is not allowed to read should not stay on the phone either. A
 * passing failure (rate limit, server error) leaves the copy as it was.
 */
export async function fetchStockAndKeep(
  identity: RequestIdentity,
): Promise<BrowseResult<{ rows: DeviceTagSummary[] }>> {
  const started = generation;
  const result = await fetchStockTags(identity);
  if (started !== generation) return result; // signed out or in meanwhile; keep nothing
  if (result.kind === "ok") await keepStock(identity.baseUrl, result.data.rows);
  if (deniedAccess(result)) await dropSaved();
  return result;
}

/**
 * The live list, or the saved one when the server cannot be reached.
 *
 * `savedAt` is null for a live read and the time of the copy otherwise, so the
 * form can say how old the list it is showing is. Only an OFFLINE failure falls
 * back: a refusal means this person may not see Tag storage at all.
 */
export async function stockWithSavedCopy(
  identity: RequestIdentity,
  profileId?: string | null,
  options: { includeUnconfirmed?: boolean } = {},
): Promise<BrowseResult<{ rows: StockRow[]; savedAt: number | null }>> {
  const result = await fetchStockAndKeep(identity);
  const links = await tagLinks();
  // Never dropped for sharing an ID with a live tag: that is exactly the clash
  // the server settles at sync, and the two are different collars.
  const local = profileId
    ? await localStockRows(profileId, identity.baseUrl, {
        includeUnconfirmed: options.includeUnconfirmed,
        links,
      })
    : [];

  if (result.kind === "ok") {
    return { kind: "ok", data: { rows: [...result.data.rows, ...local], savedAt: null } };
  }
  if (result.kind === "offline") {
    const saved = await savedStock(identity.baseUrl);
    if (saved) {
      /*
        Minus every tag this phone has already chosen and not seen linked:
        waiting links, and refused ones too — a refusal says the tag was taken,
        replaced or deactivated, which the saved list predates. The live list
        stops offering a tag once its link lands; a saved list was taken before
        that, and would offer the same tag to the next animal.
      */
      const chosen = new Set(links.map((link) => link.label));
      return {
        kind: "ok",
        data: {
          rows: [...saved.rows.filter((tag) => !chosen.has(tag.label)), ...local],
          savedAt: saved.savedAt,
        },
      };
    }
    // No saved list, but tags numbered here can still be chosen.
    if (local.length > 0) return { kind: "ok", data: { rows: local, savedAt: null } };
  }
  return result;
}

/** A row of Tag storage; `offlineTagId` marks one numbered on this phone, not yet synced. */
export type StockRow = DeviceTagSummary & { offlineTagId?: string };

/**
 * Tags numbered on this phone with no signal, read back, not yet registered,
 * and not already chosen for an animal. Offered beside Tag storage so a tag
 * can be numbered and given to an animal in the same dead spot; the link waits
 * for the tag to register and uses the ID it ends up with (tag-links.ts).
 */
/**
 * Tags numbered on this phone for Tag Storage / pet selection.
 * By default exposes only confirmed tags (`status: "active"`); passing
 * `includeUnconfirmed: true` also surfaces unfinished `issued` tags waiting
 * for scan-back before linking.
 */
export async function localStockRows(
  profileId: string,
  baseUrl: string,
  options: { includeUnconfirmed?: boolean; links?: readonly { offlineTagId?: string }[] } = {},
): Promise<StockRow[]> {
  const links = options.links ?? (await tagLinks());
  const excludeIds = new Set(
    links.map((link) => link.offlineTagId).filter((id): id is string => typeof id === "string"),
  );
  const tags = await localStockTags(
    { profileId, baseUrl },
    { includeUnconfirmed: options.includeUnconfirmed, excludeIds },
  );
  return tags.map((tag) => ({
    id: `offline:${tag.id}`,
    label: currentLabel(tag),
    status: tag.stage === "confirmed" ? "active" : "issued",
    issuedAt: new Date(tag.createdAt).toISOString(),
    offlineTagId: tag.id,
  }));
}

/**
 * One page of Tag storage, for the Tag Storage screen.
 *
 * `rows` are the office's stock for the page asked (the server cuts it), or
 * this page of the saved copy when there is no signal. `local` are the tags
 * numbered on this phone and not yet registered: they exist only here, so they
 * are shown whole beside the page, marked as waiting to sync, and are never
 * part of the server's numbers.
 *
 * Unlike `fetchStockAndKeep` this does not save what it reads, because a page
 * is not the whole list the offline registration form needs. It asks for the
 * whole list to be refreshed instead, at most every few minutes (`force` skips
 * the wait, for after the screen has changed the stock itself). A server that
 * predates paging sends everything and is kept and cut here.
 */
export interface StockPage {
  rows: StockRow[];
  total: number;
  page: number;
  pageCount: number;
  readyCount: number;
  local: StockRow[];
  /** When the saved copy was taken; null for a live read. */
  savedAt: number | null;
  offline: boolean;
}

export async function stockPageWithLocal(
  identity: RequestIdentity,
  profileId: string | null | undefined,
  page: number,
  options: { force?: boolean } = {},
): Promise<BrowseResult<StockPage>> {
  const started = generation;
  const result = await fetchStockTags(identity, page);
  const links = await tagLinks();
  const local = profileId
    ? await localStockRows(profileId, identity.baseUrl, { includeUnconfirmed: true, links })
    : [];
  const ready = (rows: readonly DeviceTagSummary[]) =>
    rows.filter((tag) => tag.status === "active").length;

  if (result.kind === "ok") {
    const body = result.data;
    const meta = pageMetaIn(body);
    if (started === generation) {
      if (meta) void refreshStockQuietly(identity, { force: options.force });
      else await keepStock(identity.baseUrl, body.rows);
    }
    if (meta) {
      return {
        kind: "ok",
        data: {
          rows: body.rows,
          total: meta.total,
          page: Math.max(1, meta.page),
          pageCount: Math.max(1, meta.pageCount),
          readyCount: body.readyCount ?? ready(body.rows),
          local,
          savedAt: null,
          offline: false,
        },
      };
    }
    const cut = sliceOfflinePage(body.rows, page);
    return {
      kind: "ok",
      data: {
        rows: cut.rows,
        total: cut.total,
        page: cut.page,
        pageCount: cut.pageCount,
        readyCount: ready(body.rows),
        local,
        savedAt: null,
        offline: false,
      },
    };
  }

  if (result.kind === "offline") {
    const saved = await savedStock(identity.baseUrl);
    if (saved || local.length > 0) {
      // A tag already chosen for an animal is not stock, whatever the old copy says.
      const chosen = new Set(links.map((link) => link.label));
      const rows = saved ? saved.rows.filter((tag) => !chosen.has(tag.label)) : [];
      const cut = sliceOfflinePage(rows, page);
      return {
        kind: "ok",
        data: {
          rows: cut.rows,
          total: cut.total,
          page: cut.page,
          pageCount: cut.pageCount,
          readyCount: ready(rows),
          local,
          savedAt: saved?.savedAt ?? null,
          offline: true,
        },
      };
    }
  }
  if (started === generation && deniedAccess(result)) await dropSaved();
  return result;
}

/**
 * The sync's refresh: throttled, and silent.
 *
 * Runs after every drain, which on a timer is every few seconds; the list does
 * not need that, so it waits out `REFRESH_EVERY_MS` — unless `force`, which the
 * sync passes after linking a tag, so the linked tag leaves the saved list
 * before the phone can go offline again. Once access is denied it stops asking
 * until the next sign-in, so a phone whose account cannot manage tags is not
 * sending a doomed request every cycle.
 */
export async function refreshStockQuietly(
  identity: RequestIdentity,
  options: { now?: number; force?: boolean } = {},
): Promise<void> {
  const now = options.now ?? Date.now();
  if (refused || (!options.force && now - lastRefresh < REFRESH_EVERY_MS)) return;
  lastRefresh = now;
  const started = generation;
  try {
    const result = await fetchStockAndKeep(identity);
    if (started === generation && deniedAccess(result)) refused = true;
  } catch {
    // Offline or a timeout: the next sync tries again.
  }
}

/** "12 minutes", "3 hours", "2 days": how old a saved list is, for the form to say. */
export function savedAgo(savedAt: number, now: number = Date.now()): string {
  const minutes = Math.max(1, Math.round((now - savedAt) / 60000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/**
 * Start again: whenever a session starts or ends.
 *
 * Also cancels, in effect, any read still in flight — it will find the
 * generation moved on and keep nothing.
 */
export async function forgetStock(): Promise<void> {
  generation += 1;
  lastRefresh = 0;
  refused = false;
  await dropSaved();
}

/** Only the saved list; the session's state stays. On a permission refusal. */
async function dropSaved(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORE_KEY);
  } catch {
    // Nothing to do.
  }
}
