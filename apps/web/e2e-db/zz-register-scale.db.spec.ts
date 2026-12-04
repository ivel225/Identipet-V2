import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { DEFAULT_PAGE_SIZE, offlineRegisterSnapshotSchema } from "@identipet/domain";
import { ACCOUNTS, PASSWORD, statePath } from "./support/accounts";
import { sql } from "./support/sql";

test.use({ storageState: statePath("administrator") });

test("downloads every record in a large register and reaches the advertised last pages", async ({
  request,
}) => {
  test.setTimeout(120_000);
  const suffix = randomUUID().slice(0, 8);
  const names = {
    active: "ScaleActive" + suffix,
    archived: "ScaleArchived" + suffix,
    pet: "ScalePet" + suffix,
    tag: "Z" + suffix.toUpperCase(),
  };
  let snapshotId: string | undefined;
  let nextSnapshotId: string | undefined;
  try {
    sql(`
      insert into public.owners (first_name, last_name, registration_status)
      select '${names.active}', 'Household' || i, 'verified' from generate_series(1, 20001) n(i);

      insert into public.owners (first_name, last_name, registration_status, archived_at, archive_reason)
      select '${names.archived}', 'Household' || i, 'verified', now(), 'Synthetic test'
      from generate_series(1, 1001) n(i);

      insert into public.pets (owner_id, name, species, sex, registration_status)
      select id, '${names.pet}', 'dog', 'unknown', 'verified'
      from public.owners where first_name = '${names.active}' order by id limit 5005;

      insert into public.nfc_tags (token_hash, label, status, verified_at)
      select encode(sha256(convert_to('${names.tag}:' || i, 'UTF8')), 'hex'),
        '${names.tag}-' || lpad(i::text, 5, '0'), 'active', now()
      from generate_series(1, 22001) n(i);
    `);

    const report = await request.get("/api/reports/owners");
    expect(report.status()).toBe(200);
    const csv = (await report.text()).split("\r\n");
    expect(csv.filter((row) => row.includes(names.active))).toHaveLength(20001);
    expect(csv.filter((row) => row.includes(names.archived))).toHaveLength(1001);

    const auth = await request.post("/api/auth/token", {
      data: { grant: "password", email: ACCOUNTS.field_personnel.email, password: PASSWORD },
    });
    expect(auth.status()).toBe(200);
    const { accessToken } = await auth.json();
    const headers = { Authorization: "Bearer " + accessToken };

    // The last page, at the shared page size the phone and console both use.
    const lastOwnerPage = Math.ceil(20001 / DEFAULT_PAGE_SIZE);
    const ownerList = await request.get("/api/owners/search", {
      headers,
      params: { q: names.active, page: lastOwnerPage },
    });
    expect(ownerList.status()).toBe(200);
    expect(await ownerList.json()).toMatchObject({
      page: lastOwnerPage,
      pageCount: lastOwnerPage,
      total: 20001,
    });
    const lastPetPage = Math.ceil(5005 / DEFAULT_PAGE_SIZE);
    const petList = await request.get("/api/pets/list", {
      headers,
      params: { q: names.pet, page: lastPetPage },
    });
    expect(petList.status()).toBe(200);
    expect(await petList.json()).toMatchObject({
      page: lastPetPage,
      pageCount: lastPetPage,
      total: 5005,
    });

    const start = await request.get("/api/offline-register?part=1", { headers });
    expect(start.status()).toBe(200);
    const first = offlineRegisterSnapshotSchema.parse(await start.json());
    snapshotId = first.snapshotId;
    expect(snapshotId).toBeTruthy();
    expect(first.parts).toBeGreaterThan(1);

    // Archive after part 1, then ask for a new snapshot. The first download still
    // has the original records and the new download uses a different ID.
    sql(`
      update public.owners set archived_at = now(), archive_reason = 'Synthetic test'
      where id = (
        select o.id from public.owners o
        where o.first_name = '${names.active}' and not exists (
          select 1 from public.pets p where p.owner_id = o.id
        )
        order by o.id desc limit 1
      );
    `);
    const newest = await request.get("/api/offline-register?part=1", { headers });
    expect(newest.status()).toBe(200);
    nextSnapshotId = offlineRegisterSnapshotSchema.parse(await newest.json()).snapshotId;
    expect(nextSnapshotId).not.toBe(snapshotId);

    const pages = [first];
    for (let part = 2; part <= first.parts!; part++) {
      const response = await request.get("/api/offline-register", {
        headers,
        params: { part, snapshotId: snapshotId! },
      });
      expect(response.status()).toBe(200);
      const bytes = await response.body();
      expect(bytes.byteLength).toBeLessThanOrEqual(3_000_000);
      const page = offlineRegisterSnapshotSchema.parse(JSON.parse(bytes.toString("utf8")));
      expect(page).toMatchObject({ part, snapshotId, generatedAt: first.generatedAt });
      pages.push(page);
    }
    const owners = pages
      .flatMap((page) => page.owners)
      .filter((row) => row.firstName === names.active);
    const tags = pages
      .flatMap((page) => page.tags)
      .filter((row) => row.label?.startsWith(names.tag));
    expect(owners).toHaveLength(20001);
    expect(new Set(owners.map((row) => row.id)).size).toBe(20001);
    expect(tags).toHaveLength(22001);
    expect(new Set(tags.map((row) => row.tokenDigest)).size).toBe(22001);
  } finally {
    sql(`
      delete from public.nfc_tags where label like '${names.tag}-%';
      delete from public.pets where name = '${names.pet}';
      delete from public.owners where first_name in ('${names.active}', '${names.archived}');
      ${[snapshotId, nextSnapshotId]
        .flatMap((id) =>
          id ? ["delete from public.offline_register_snapshots where id = '" + id + "';"] : [],
        )
        .join("\n")}
    `);
  }
});
