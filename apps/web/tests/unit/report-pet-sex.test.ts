// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { viewer } = vi.hoisted(() => ({ viewer: vi.fn() }));
vi.mock("@/lib/session/viewer", () => ({ getApiViewer: viewer }));
vi.mock("@/lib/data/source", () => ({ DATA_SOURCE: "fixtures" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { resetStore, store } from "@/lib/data/store";
import { GET as getReport } from "@/app/api/reports/[kind]/route";

/* Detailed pet exports preserve unknown sex; the species count summary omits it. */

const ADMIN = {
  profile: { id: "a0000000-0000-4000-8000-000000000001", displayName: "Ana Reyes" },
  role: "administrator",
  active: true,
};

async function csv(kind: string) {
  viewer.mockResolvedValue(ADMIN);
  const response = await getReport(
    new NextRequest(new URL(`/api/reports/${kind}`, "https://identipet.test")),
    { params: Promise.resolve({ kind }) },
  );
  expect(response.status).toBe(200);
  return (await response.text()).replace(/^﻿/, "").split("\r\n");
}

describe("reports with a pet whose sex was not recorded", () => {
  beforeEach(() => {
    resetStore();
    viewer.mockReset();
    store().pets[0]!.sex = "unknown";
  });

  it("prints Not recorded in the pet register", async () => {
    const pet = store().pets[0]!;
    const lines = await csv("pets");
    const row = lines.find((line) => line.startsWith(`${pet.name},`));
    expect(row?.split(",")[3]).toBe("Not recorded");
    // Others print the same words staff see on screen, not the stored code.
    expect(lines.some((line) => /,(Male|Female),/.test(line))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/,(male|female|unknown),/);
  });

  it("omits unrecorded sex from the species summary while keeping totals consistent", async () => {
    const lines = await csv("species-summary");
    const header = lines.find((line) => line.includes("SUB TOTAL"))!;
    expect(header).toBe("Species,FEMALE,MALE,SUB TOTAL");
    expect(lines.join("\n")).not.toContain("NOT RECORDED");
    expect(header).not.toContain("UNKNOWN");

    const columns = header.split(",");
    const total = lines
      .find((line) => line.startsWith("GRAND TOTAL"))!
      .split(",")
      .map(Number);
    const sexColumns = columns.slice(1, -1).map((_, i) => total[i + 1]!);
    expect(sexColumns.reduce((a, b) => a + b, 0)).toBe(total.at(-1));
  });
});
