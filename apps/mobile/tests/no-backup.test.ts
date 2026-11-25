import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

describe("disabling Android Auto-Backup (audit item 9)", () => {
  it("sets android:allowBackup=false and tools:replace via the config plugin", async () => {
    const plugin = require("../plugins/with-no-backup.js");
    const modResults = {
      manifest: {
        $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
        application: [{ $: { "android:name": ".MainApplication", "android:allowBackup": "true" } }],
      },
    };
    const config = plugin({ mods: {} } as never) as {
      mods: {
        android: {
          manifest: (c: unknown) => Promise<{ modResults: typeof modResults }>;
        };
      };
    };
    const result = await config.mods.android.manifest({ modResults, modRequest: {} });
    const app = result.modResults.manifest.application[0]!.$ as Record<string, string>;
    expect(app["android:allowBackup"]).toBe("false");
    expect(app["tools:replace"]).toContain("android:allowBackup");
  });

  it("is registered in app.json and applied in AndroidManifest.xml", () => {
    const app = require("../app.json") as { expo: { plugins: unknown[] } };
    expect(app.expo.plugins).toContain("./plugins/with-no-backup");
    const manifest = readFileSync(
      join(__dirname, "../android/app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).not.toContain('android:allowBackup="true"');
  });
});
