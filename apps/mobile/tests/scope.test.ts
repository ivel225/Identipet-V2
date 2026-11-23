import { describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));

const scope = await import("../src/scope");

describe("one account on one deployment", () => {
  it("treats spellings of the same server as one deployment", () => {
    expect(scope.normaliseDeployment("https://IdentiPet.example:443/")).toBe(
      "https://identipet.example",
    );
    expect(scope.normaliseDeployment("http://192.168.1.4:3001")).toBe("http://192.168.1.4:3001");
  });

  it("gives different accounts and servers different storage names", () => {
    const a = scope.scopeId(scope.scopeFor("ana", "https://identipet.example"));
    const b = scope.scopeId(scope.scopeFor("lito", "https://identipet.example"));
    const c = scope.scopeId(scope.scopeFor("ana", "https://test.identipet.example"));
    expect(new Set([a, b, c]).size).toBe(3);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).not.toContain("ana");
  });

  it("moves the generation whenever the account changes, and not otherwise", () => {
    const start = scope.currentGeneration();
    scope.setActiveScope(scope.scopeFor("ana", "https://identipet.example"));
    const signedIn = scope.currentGeneration();
    expect(signedIn).toBeGreaterThan(start);
    scope.setActiveScope(scope.scopeFor("ana", "https://identipet.example/"));
    expect(scope.currentGeneration()).toBe(signedIn);
    scope.setActiveScope(null);
    expect(scope.isCurrentGeneration(signedIn)).toBe(false);
  });
});

describe("the offline authorization window", () => {
  const T = Date.parse("2026-11-10T08:00:00Z");
  const DAY = 24 * 60 * 60 * 1000;

  it("is open just before seven days and closed at seven days", () => {
    expect(scope.offlineAccessFrom(T, T + 7 * DAY - 1).allowed).toBe(true);
    expect(scope.offlineAccessFrom(T, T + 7 * DAY)).toMatchObject({
      allowed: false,
      reason: "window_expired",
    });
  });

  it("is closed with no check ever recorded", () => {
    expect(scope.offlineAccessFrom(undefined, T)).toMatchObject({
      allowed: false,
      reason: "never_authorized",
    });
  });

  it("does not treat a clock set back before the check as fresh", () => {
    expect(scope.offlineAccessFrom(T, T - DAY).allowed).toBe(false);
  });
});
