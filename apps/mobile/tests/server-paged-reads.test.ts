import { afterEach, describe, expect, it, vi } from "vitest";
import { pageMetaIn, serverPageOf } from "../src/server-page";

/**
 * The five lists that used to read everything and cut pages on the phone now
 * ask the server for one page at a time. These check what is asked, and what
 * the phone makes of an answer from a server that predates paging.
 */

const { fetchArchive, fetchAudit, fetchUserAdmin, fetchDue, fetchStockTags } =
  await import("../src/api");

const identity = { baseUrl: "http://office.test", role: "administrator" as const };

function urlOfLastRequest(fetchMock: ReturnType<typeof vi.fn>): URL {
  return new URL(String(fetchMock.mock.calls.at(-1)?.[0]));
}

function reply(body: unknown = {}) {
  const fetchMock = vi.fn(() =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("the phone asks the server for one page", () => {
  it("of the archive, one page for each of its three sections", async () => {
    const fetchMock = reply();
    await fetchArchive(identity, { ownersPage: 2, petsPage: 3, tagsPage: 4 });
    const url = urlOfLastRequest(fetchMock);
    expect(url.pathname).toBe("/api/archive");
    expect(url.searchParams.get("ownersPage")).toBe("2");
    expect(url.searchParams.get("petsPage")).toBe("3");
    expect(url.searchParams.get("tagsPage")).toBe("4");
  });

  it("of the audit log, one page of entries and one of scans", async () => {
    const fetchMock = reply();
    await fetchAudit(identity, { eventsPage: 5, scansPage: 2 });
    const url = urlOfLastRequest(fetchMock);
    expect(url.searchParams.get("eventsPage")).toBe("5");
    expect(url.searchParams.get("scansPage")).toBe("2");
  });

  it("of staff", async () => {
    const fetchMock = reply();
    await fetchUserAdmin(identity, 3);
    expect(urlOfLastRequest(fetchMock).searchParams.get("page")).toBe("3");
  });

  it("of the due list, with the barangay", async () => {
    const fetchMock = reply();
    await fetchDue("b-7", identity, 2);
    const url = urlOfLastRequest(fetchMock);
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("barangay")).toBe("b-7");
  });

  it("of tag storage", async () => {
    const fetchMock = reply();
    await fetchStockTags(identity, 2);
    expect(urlOfLastRequest(fetchMock).searchParams.get("page")).toBe("2");
  });

  it("and still reads the whole list when no page is given (the offline copy needs it)", async () => {
    const fetchMock = reply();
    await fetchStockTags(identity);
    expect(urlOfLastRequest(fetchMock).search).toBe("");
  });
});

describe("the page the phone shows", () => {
  const rows = Array.from({ length: 45 }, (_, i) => i + 1);

  it("is the server's page, with the server's totals", () => {
    const meta = { total: 45, page: 2, pageSize: 20, pageCount: 3 };
    const page = serverPageOf(rows.slice(20, 40), meta, 2);
    expect(page.rows).toHaveLength(20);
    expect(page).toMatchObject({ total: 45, page: 2, pageCount: 3 });
  });

  it("is cut on the phone when an older server sent everything and no numbers", () => {
    expect(pageMetaIn({ rows } as never)).toBeUndefined();
    const page = serverPageOf(rows, undefined, 3);
    expect(page.rows).toEqual([41, 42, 43, 44, 45]);
    expect(page).toMatchObject({ total: 45, page: 3, pageCount: 3 });
  });

  it("follows the server when it clamps a page that no longer exists", () => {
    const meta = { total: 45, page: 3, pageSize: 20, pageCount: 3 };
    expect(serverPageOf([41, 42, 43, 44, 45], meta, 9).page).toBe(3);
  });
});
