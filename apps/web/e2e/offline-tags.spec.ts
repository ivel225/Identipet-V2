import { test, expect } from "@playwright/test";

/**
 * Blank tags numbered on a phone with no signal, arriving when it syncs.
 *
 * The office's rule for two phones that chose the same ID offline: the first
 * to sync keeps it, and the second is given the next free number, told so, and
 * tells its user to write the new ID on the tag. These pin that rule, that a
 * retried sync is the same tag rather than a second one, and that nobody
 * without manage_tags can register one.
 */

const ROLE = "x-identipet-dev-role";
const STAFF = { [ROLE]: "veterinary_staff" };
const FIELD = { [ROLE]: "field_personnel" };

const chip = () => `identipet:v1:${crypto.randomUUID().replaceAll("-", "")}`;
const freshId = () => `OFF-${Date.now() % 1_000_000}${Math.floor(Math.random() * 1000)}`;

test.describe("numbering a tag offline", () => {
  test("keeps the proposed ID when nobody has it, as a confirmed stock tag", async ({
    request,
  }) => {
    const proposedLabel = freshId();
    const response = await request.post("/api/tags/stock/offline", {
      headers: STAFF,
      data: { operationId: crypto.randomUUID(), payload: chip(), proposedLabel, confirmed: true },
    });

    expect(response.status()).toBe(201);
    const body = await response.json();
    expect(body).toMatchObject({ label: proposedLabel, renumbered: false, replayed: false });
    expect(body.status).toBe("active");

    const stock = await (await request.get("/api/tags/stock", { headers: STAFF })).json();
    const row = stock.rows.find((r: { label: string }) => r.label === proposedLabel);
    expect(row?.status).toBe("active");
  });

  test("first to sync keeps the ID; the second gets the next free number", async ({ request }) => {
    const proposedLabel = freshId();
    const first = await request.post("/api/tags/stock/offline", {
      headers: STAFF,
      data: { operationId: crypto.randomUUID(), payload: chip(), proposedLabel, confirmed: true },
    });
    const second = await request.post("/api/tags/stock/offline", {
      headers: STAFF,
      data: { operationId: crypto.randomUUID(), payload: chip(), proposedLabel, confirmed: true },
    });

    expect((await first.json()).label).toBe(proposedLabel);
    const renumbered = await second.json();
    expect(second.status()).toBe(201);
    expect(renumbered.renumbered).toBe(true);
    expect(renumbered.label).toMatch(/^CDO-\d{6}$/);
    expect(renumbered.label).not.toBe(proposedLabel);
    expect(renumbered.message).toContain(`Write ${renumbered.label} on the tag`);
  });

  test("a retried sync returns the same tag instead of a second one", async ({ request }) => {
    const operationId = crypto.randomUUID();
    const payload = chip();
    const proposedLabel = freshId();
    const data = { operationId, payload, proposedLabel, confirmed: true };

    const first = await (
      await request.post("/api/tags/stock/offline", { headers: STAFF, data })
    ).json();
    const retry = await request.post("/api/tags/stock/offline", { headers: STAFF, data });

    expect(retry.status()).toBe(200);
    const again = await retry.json();
    expect(again).toMatchObject({ tagId: first.tagId, label: first.label, replayed: true });

    const stock = await (await request.get("/api/tags/stock", { headers: STAFF })).json();
    expect(stock.rows.filter((r: { label: string }) => r.label === proposedLabel)).toHaveLength(1);
  });

  test("the same numbering with a different chip is refused", async ({ request }) => {
    const operationId = crypto.randomUUID();
    const proposedLabel = freshId();
    await request.post("/api/tags/stock/offline", {
      headers: STAFF,
      data: { operationId, payload: chip(), proposedLabel, confirmed: true },
    });
    const clash = await request.post("/api/tags/stock/offline", {
      headers: STAFF,
      data: { operationId, payload: chip(), proposedLabel, confirmed: true },
    });
    expect(clash.status()).toBe(409);
  });

  test("a tag not read back stays issued, not active", async ({ request }) => {
    const response = await request.post("/api/tags/stock/offline", {
      headers: STAFF,
      data: {
        operationId: crypto.randomUUID(),
        payload: chip(),
        proposedLabel: freshId(),
        confirmed: false,
      },
    });
    expect((await response.json()).status).toBe("issued");
  });

  test("a read-back sent later upgrades an unconfirmed tag", async ({ request }) => {
    const data = {
      operationId: crypto.randomUUID(),
      payload: chip(),
      proposedLabel: freshId(),
      confirmed: false,
    };
    const first = await (
      await request.post("/api/tags/stock/offline", { headers: STAFF, data })
    ).json();
    expect(first.status).toBe("issued");

    const later = await request.post("/api/tags/stock/offline", {
      headers: STAFF,
      data: { ...data, confirmed: true },
    });
    expect(later.status()).toBe(200);
    expect(await later.json()).toMatchObject({
      tagId: first.tagId,
      replayed: true,
      status: "active",
    });
  });

  test("refuses anyone who cannot manage tags", async ({ request }) => {
    const response = await request.post("/api/tags/stock/offline", {
      headers: FIELD,
      data: {
        operationId: crypto.randomUUID(),
        payload: chip(),
        proposedLabel: freshId(),
        confirmed: true,
      },
    });
    expect(response.status()).toBe(403);
  });

  test("refuses a malformed ID, chip code or operation id", async ({ request }) => {
    const good = {
      operationId: crypto.randomUUID(),
      payload: chip(),
      proposedLabel: freshId(),
      confirmed: true,
    };
    for (const bad of [
      { ...good, proposedLabel: "no spaces allowed" },
      { ...good, payload: "identipet:v1:zz" },
      { ...good, operationId: "not-a-uuid" },
    ]) {
      const response = await request.post("/api/tags/stock/offline", { headers: STAFF, data: bad });
      expect(response.status()).toBe(400);
    }
  });
});
