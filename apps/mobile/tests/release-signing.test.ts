import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { addReleaseSigning } = require("../plugins/with-release-signing.js") as {
  addReleaseSigning: (contents: string) => string;
};

/**
 * The plugin that stops a release being signed with the debug key.
 *
 * It edits a GENERATED file, so nothing else can check it: `android/` is
 * gitignored, rewritten by every prebuild, and absent on a fresh clone. The
 * only way to know the surgery still works is to perform it on a copy of the
 * template here.
 *
 * The failure this guards against is silent in the worst way. If Expo rewords
 * the template and the replacement stops matching, a build still succeeds — it
 * simply signs the release with the debug key, whose password is `android` and
 * which every Android developer has. Nobody finds out until somebody cannot
 * ship an update, by which time the wrong key is on every phone in the pilot.
 */

/** What Expo's template actually contains, as of SDK 57. */
const TEMPLATE = `
android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug
            minifyEnabled enableMinifyInReleaseBuilds
        }
    }
}
`;

describe("teaching the generated project to sign a release", () => {
  it("adds a release signing config that reads the properties, not the repository", () => {
    const result = addReleaseSigning(TEMPLATE);

    expect(result).toContain("IDENTIPET_UPLOAD_STORE_FILE");
    expect(result).toContain("storeFile file(IDENTIPET_UPLOAD_STORE_FILE)");

    /*
      Referenced, never carried. The debug block's own `file('debug.keystore')`
      is left alone — that key is meant to be public and is what makes a fresh
      clone runnable.
    */
    expect(result).not.toContain("identipet-release.keystore");
    expect(result).not.toContain(".identipet");
    // The only quoted password in the file is still the debug one.
    const quotedPasswords = result.match(/storePassword\s+'[^']*'/g) ?? [];
    expect(quotedPasswords).toEqual(["storePassword 'android'"]);
  });

  it("stops the release build type using the debug key", () => {
    const result = addReleaseSigning(TEMPLATE);

    // The debug BUILD TYPE still uses the debug key, which is correct.
    expect(result).toContain("debug {\n            signingConfig signingConfigs.debug");

    // The release one no longer does, unconditionally.
    expect(result).toContain("? signingConfigs.release");
    expect(result).not.toContain(
      "// see https://reactnative.dev/docs/signed-apk-android.\n            signingConfig signingConfigs.debug",
    );
  });

  it("leaves a machine without the key able to build", () => {
    /*
      The guard matters as much as the signing does. A developer who has never
      created a keystore must still be able to run the app; only shipping is
      denied to them.
    */
    const result = addReleaseSigning(TEMPLATE);

    expect(result).toContain("project.hasProperty('IDENTIPET_UPLOAD_STORE_FILE')");
    expect(result).toContain(": signingConfigs.debug");
  });

  it("is safe to apply twice", () => {
    // `prebuild` may be run over an existing project. A second signingConfigs
    // entry does not fail loudly — it fails when somebody tries to ship.
    const once = addReleaseSigning(TEMPLATE);
    const twice = addReleaseSigning(once);

    expect(twice).toBe(once);
    expect(twice.match(/IDENTIPET_UPLOAD_STORE_FILE\b/g)?.length).toBe(
      once.match(/IDENTIPET_UPLOAD_STORE_FILE\b/g)?.length,
    );
  });

  it("refuses loudly if Expo changes the template", () => {
    /*
      The important one. Silence here means shipping the debug key, so a
      template this plugin no longer recognises must stop the build rather than
      quietly do nothing.
    */
    const changed = TEMPLATE.replace(
      "            // Caution! In production, you need to generate your own keystore file.\n" +
        "            // see https://reactnative.dev/docs/signed-apk-android.\n" +
        "            signingConfig signingConfigs.debug",
      "            signingConfig signingConfigs.somethingElse",
    );

    expect(() => addReleaseSigning(changed)).toThrow(/could not find the template/i);
  });

  it("refuses a build file with no signingConfigs block at all", () => {
    expect(() => addReleaseSigning("android {\n  buildTypes {}\n}")).toThrow(/signingConfigs/);
  });
});
