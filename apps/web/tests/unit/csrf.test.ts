import { describe, expect, it } from "vitest";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";

function headers(values: Record<string, string> = {}) {
  return new Headers({ host: "identipet.example", ...values });
}

describe("cross-site mutation guard", () => {
  it("rejects a browser request marked cross-site", async () => {
    const refusal = rejectCrossSiteMutation(headers({ "sec-fetch-site": "cross-site" }));

    expect(refusal?.status).toBe(403);
    await expect(refusal?.json()).resolves.toMatchObject({ error: "forbidden" });
  });

  it("rejects a mismatched or malformed Origin", () => {
    expect(rejectCrossSiteMutation(headers({ origin: "https://attacker.example" }))?.status).toBe(
      403,
    );
    expect(rejectCrossSiteMutation(headers({ origin: "not a URL" }))?.status).toBe(403);
  });

  it("allows same-origin browser requests and bearer clients without browser headers", () => {
    expect(rejectCrossSiteMutation(headers({ origin: "https://identipet.example" }))).toBeNull();
    expect(rejectCrossSiteMutation(headers({ authorization: "Bearer device-token" }))).toBeNull();
  });
});
