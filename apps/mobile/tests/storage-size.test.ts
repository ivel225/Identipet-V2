import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

/** The storage ceiling is set by the build, and survives `expo prebuild`. */
const require = createRequire(import.meta.url);

describe("the app's storage ceiling", () => {
  it("raises AsyncStorage's Android database from 6 MB to 512 MB", async () => {
    const plugin = require("../plugins/with-storage-size.js");
    let props: { type: string; key: string; value: string }[] = [
      { type: "property", key: "org.gradle.jvmargs", value: "-Xmx2048m" },
    ];
    const config = plugin({ mods: {} } as never) as {
      mods: {
        android: { gradleProperties: (c: unknown) => Promise<{ modResults: typeof props }> };
      };
    };
    const result = await config.mods.android.gradleProperties({
      modResults: props,
      modRequest: {},
    });
    props = result.modResults;
    expect(props.find((p) => p.key === "AsyncStorage_db_size_in_MB")?.value).toBe("512");
  });

  it("is registered in app.json", () => {
    const app = require("../app.json") as { expo: { plugins: unknown[] } };
    expect(app.expo.plugins).toContain("./plugins/with-storage-size");
  });
});
