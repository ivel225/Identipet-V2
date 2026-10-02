import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: {} }));
vi.mock("expo-network", () => ({}));

const { isReachable } = await import("../src/connectivity");

describe("isReachable", () => {
  it("prefers reachability over a bare connection", () => {
    // Hall Wi-Fi with no upstream: connected, not reachable.
    expect(isReachable({ isConnected: true, isInternetReachable: false })).toBe(false);
    expect(isReachable({ isConnected: true, isInternetReachable: true })).toBe(true);
  });

  it("falls back to the connection when reachability is unknown", () => {
    expect(isReachable({ isConnected: true })).toBe(true);
  });

  it("reads an unknown state as offline", () => {
    expect(isReachable({})).toBe(false);
  });
});
