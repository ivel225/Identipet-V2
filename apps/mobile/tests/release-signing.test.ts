import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { addReleaseSigning, CITY_APPLICATION_ID } =
  require("../plugins/with-release-signing.js") as {
    addReleaseSigning: (contents: string, applicationId: string) => string;
    CITY_APPLICATION_ID: string;
  };

/**
 * The plugin that stops a release being signed with the debug key — and stops
 * the city key signing anything but the city's app.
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
 *
 * The reverse failure is the one the test app hit: a release built as a
 * different app (`ph.gov.city.identipet.field.test`) signed with the city key.
 */

const CITY = CITY_APPLICATION_ID;
const TEST_APP = "ph.gov.city.identipet.field.test";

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

/** The template with a suffix on the release build type. */
const SUFFIXED = TEMPLATE.replace(
  "        release {\n",
  "        release {\n            applicationIdSuffix '.test'\n",
);

describe("teaching the generated project to sign a release", () => {
  it("adds a release signing config that reads the properties, not the repository", () => {
    const result = addReleaseSigning(TEMPLATE, CITY);

    expect(result).toContain("IDENTIPET_UPLOAD_STORE_FILE");
    expect(result).toContain("storeFile file(IDENTIPET_UPLOAD_STORE_FILE)");

    /*
      Referenced, never carried. The debug block's own `file('debug.keystore')`
      is left alone — that key is meant to be public and is what makes a fresh
      clone runnable.
    */
    expect(result).not.toContain("identipet-release.keystore");
    // The keystore directory is never written in; the app id legitimately contains ".identipet".
    expect(result).not.toContain("~/.identipet");
    // The only quoted password in the file is still the debug one.
    const quotedPasswords = result.match(/storePassword\s+'[^']*'/g) ?? [];
    expect(quotedPasswords).toEqual(["storePassword 'android'"]);
  });

  it("stops the city's release build type using the debug key when the properties are absent", () => {
    const result = addReleaseSigning(TEMPLATE, CITY);

    // The debug BUILD TYPE still uses the debug key, which is correct.
    expect(result).toContain("debug {\n            signingConfig signingConfigs.debug");

    // The release one uses the city key only when the properties exist.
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
    const result = addReleaseSigning(TEMPLATE, CITY);

    expect(result).toContain("project.hasProperty('IDENTIPET_UPLOAD_STORE_FILE')");
    expect(result).toContain(": signingConfigs.debug");
    // The guard fires only when the property is set, so without it the debug key is used.
    expect(result).toContain(
      "if (project.hasProperty('IDENTIPET_UPLOAD_STORE_FILE') && finalId != 'ph.gov.city.identipet.field')",
    );
  });

  it("is safe to apply twice", () => {
    // `prebuild` may be run over an existing project. A second signingConfigs
    // entry does not fail loudly — it fails when somebody tries to ship.
    const once = addReleaseSigning(TEMPLATE, CITY);
    const twice = addReleaseSigning(once, CITY);

    expect(twice).toBe(once);
    expect(twice.match(/IDENTIPET_UPLOAD_STORE_FILE\b/g)?.length).toBe(
      once.match(/IDENTIPET_UPLOAD_STORE_FILE\b/g)?.length,
    );
    expect(twice.match(/IDENTIPET_CITY_KEY_GUARD: begin/g)?.length).toBe(1);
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

    expect(() => addReleaseSigning(changed, CITY)).toThrow(/could not find the template/i);
    expect(() => addReleaseSigning(changed, TEST_APP)).toThrow(/could not find the template/i);
  });

  it("refuses a build file with no signingConfigs block at all, for the city's app", () => {
    expect(() => addReleaseSigning("android {\n  buildTypes {}\n}", CITY)).toThrow(
      /signingConfigs/,
    );
  });

  it("refuses to run without an application id", () => {
    expect(() => addReleaseSigning(TEMPLATE, "")).toThrow(/application id/);
    expect(() => addReleaseSigning(TEMPLATE, undefined as unknown as string)).toThrow(
      /application id/,
    );
  });
});

describe("which app the city key may sign", () => {
  it("uses the city key for the city's app id", () => {
    const result = addReleaseSigning(TEMPLATE, CITY);

    expect(result).toContain("? signingConfigs.release");
    expect(result).toContain("storeFile file(IDENTIPET_UPLOAD_STORE_FILE)");
    expect(result).toContain("IDENTIPET_CITY_KEY_GUARD: begin");
  });

  it("gives a test app id the debug key, even where the properties exist", () => {
    const result = addReleaseSigning(TEMPLATE, TEST_APP);

    // The release build type is signed with the debug key, unconditionally.
    expect(result).toContain(
      "// Not the city's app (another id, or a suffix): always the debug key.",
    );
    expect(result).toContain("release {\n            // Not the city's app");
    expect(result).not.toContain("? signingConfigs.release");
    // No city keystore reference at all, so nothing can pick it up.
    expect(result).not.toContain("IDENTIPET_UPLOAD");
    expect(result).not.toContain("IDENTIPET_CITY_KEY_GUARD");
  });

  it("gives a release with an applicationIdSuffix the debug key, even for the city's id", () => {
    const result = addReleaseSigning(SUFFIXED, CITY);

    expect(result).toContain("always the debug key");
    expect(result).not.toContain("IDENTIPET_UPLOAD");
    expect(result).not.toContain("IDENTIPET_CITY_KEY_GUARD");
  });

  it("switches a city-signed build to the debug key when it is re-prebuilt as a test app", () => {
    const city = addReleaseSigning(TEMPLATE, CITY);
    const test = addReleaseSigning(city, TEST_APP);

    expect(test).not.toContain("? signingConfigs.release");
    expect(test).not.toContain("IDENTIPET_CITY_KEY_GUARD");
    // The city keystore block from the earlier build is removed, not left behind.
    expect(test).not.toContain("IDENTIPET_UPLOAD");
    expect(test).toContain("always the debug key");
  });

  it("switches a test build back to the city key only for the city's app", () => {
    const test = addReleaseSigning(TEMPLATE, TEST_APP);
    const city = addReleaseSigning(test, CITY);

    expect(city).toContain("? signingConfigs.release");
    expect(city).toContain("IDENTIPET_CITY_KEY_GUARD: begin");
    expect(city.match(/IDENTIPET_CITY_KEY_GUARD: begin/g)?.length).toBe(1);
  });
});

describe("the Gradle guard for a city release", () => {
  it("reads the final applicationId, after any init script has changed it", () => {
    const result = addReleaseSigning(TEMPLATE, CITY);

    expect(result).toContain("androidComponents {");
    expect(result).toContain("onVariants(selector().withBuildType('release')");
    expect(result).toContain("def finalId = variant.applicationId.get()");
  });

  it("stops the build with a message rather than signing another app with the city key", () => {
    const result = addReleaseSigning(TEMPLATE, CITY);

    expect(result).toContain("throw new GradleException(");
    expect(result).toContain("would sign '");
    // The message names the id and never a password.
    expect(result).not.toMatch(/storePassword\s+[A-Za-z_]+\s*\+/);
  });

  it("does not add a guard to a build that is not the city's", () => {
    expect(addReleaseSigning(TEMPLATE, TEST_APP)).not.toContain("androidComponents");
    expect(addReleaseSigning(SUFFIXED, CITY)).not.toContain("androidComponents");
  });
});
