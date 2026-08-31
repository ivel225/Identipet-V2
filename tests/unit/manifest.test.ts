import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";

describe("PWA manifest", () => {
  const m = manifest();

  it("is installable as a standalone app", () => {
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    expect(m.scope).toBe("/");
  });

  it("identifies itself as IdentiPet", () => {
    expect(m.short_name).toBe("IdentiPet");
    expect(m.name).toContain("IdentiPet");
  });

  it("ships both a standard and a maskable icon", () => {
    const purposes = (m.icons ?? []).map((i) => i.purpose);
    expect(purposes).toContain("any");
    expect(purposes).toContain("maskable");
  });
});
