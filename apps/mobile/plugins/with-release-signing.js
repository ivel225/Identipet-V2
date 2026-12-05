const { withAppBuildGradle } = require("@expo/config-plugins");

/**
 * Teach the generated Android project how to sign a release build.
 *
 * `apps/mobile/android/` is GENERATED — `expo prebuild` writes it and
 * `.gitignore` ignores it — so editing `app/build.gradle` by hand produces a
 * signing setup that works until the next prebuild and then silently does not.
 * A config plugin is the version of that edit which survives, because it is
 * applied every time the project is generated.
 *
 * ## What it is fixing
 *
 * The template ships this, and means it:
 *
 *     release {
 *         // Caution! In production, you need to generate your own keystore file.
 *         signingConfig signingConfigs.debug
 *     }
 *
 * The debug key's password is `android` and every Android developer on earth
 * has a copy. A release signed with it is a release anybody can publish an
 * update to.
 *
 * ## Where the key is, and why it is not here
 *
 * Nowhere in this repository. The keystore lives in `~/.identipet/` and its
 * password in `~/.gradle/gradle.properties`, both outside version control, and
 * this file only references them by property name. A signing key in a
 * repository is a key that cannot be trusted again: anyone who has ever cloned
 * it can publish something Android accepts as an update to the city's app.
 *
 * ## Which app the city key may sign
 *
 * Only `ph.gov.city.identipet.field`, the city's own app id. Every other build
 * gets the debug key, even on a machine where the properties exist:
 *
 *   - a different `android.package` at prebuild (for example a `.test` app);
 *   - an `applicationIdSuffix` on the release build type.
 *
 * The package is decided here, at prebuild, from app.json. A build step that
 * changes the release applicationId AFTER prebuild (a Gradle init script does
 * this for the local test APK) is not visible here, and AGP does not let the
 * variant's signing config be reassigned. So the city release also carries a
 * Gradle guard: if the final applicationId is not the city's and the city key
 * would sign it, the build stops with a message. It never signs silently.
 *
 * ## On a machine without the key
 *
 * Debug builds are unaffected — the signing config is only USED when the four
 * properties exist. Somebody who has never set them can still work on the app;
 * they simply cannot produce a shippable artefact, and Gradle says so when they
 * try.
 *
 * ## The consequence worth writing down
 *
 * Android identifies an app by its package name AND its signing key. If this
 * keystore is lost, no future build can install over the one staff already
 * have: the only route is uninstalling from every phone, which takes any
 * unsynced captures with it. Back it up somewhere that outlives this laptop.
 */

/** The city's app id. The only app the city key may sign. */
const CITY_APPLICATION_ID = "ph.gov.city.identipet.field";

const GUARD_BEGIN = "// IDENTIPET_CITY_KEY_GUARD: begin";
const GUARD_END = "// IDENTIPET_CITY_KEY_GUARD: end";

const RELEASE_CONFIG = `
        release {
            // Supplied from ~/.gradle/gradle.properties, never from this
            // repository. Absent on a machine that is not shipping, which is
            // why every reference below is guarded.
            if (project.hasProperty('IDENTIPET_UPLOAD_STORE_FILE')) {
                storeFile file(IDENTIPET_UPLOAD_STORE_FILE)
                storePassword IDENTIPET_UPLOAD_STORE_PASSWORD
                keyAlias IDENTIPET_UPLOAD_KEY_ALIAS
                keyPassword IDENTIPET_UPLOAD_KEY_PASSWORD
            }
        }
`;

/** The exact lines the React Native template ships. */
const TEMPLATE_RELEASE_SIGNING = `            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug`;

/** The city's app: the city key when it is present on this machine. */
const OUR_RELEASE_SIGNING = `            // Signed with the city's own key when it is present on this machine;
            // see apps/mobile/plugins/with-release-signing.js.
            signingConfig project.hasProperty('IDENTIPET_UPLOAD_STORE_FILE')
                ? signingConfigs.release
                : signingConfigs.debug`;

/** Any other app (another id, or a suffix): always the debug key. */
const DEBUG_RELEASE_SIGNING = `            // Not the city's app (another id, or a suffix): always the debug key.
            signingConfig signingConfigs.debug`;

/**
 * The guard for the city's release. It reads the FINAL applicationId, after any
 * init script has changed it, and refuses to let the city key sign another id.
 * It does nothing when the properties are absent, so the debug key still works.
 */
const GUARD_BLOCK = `${GUARD_BEGIN}
// The city key may sign only the city's app. If something changes the release
// applicationId after prebuild, stop here rather than sign it with the city key.
androidComponents {
    onVariants(selector().withBuildType('release'), { variant ->
        def finalId = variant.applicationId.get()
        if (project.hasProperty('IDENTIPET_UPLOAD_STORE_FILE') && finalId != '${CITY_APPLICATION_ID}') {
            throw new GradleException("IdentiPet: the city signing key would sign '" + finalId + "', which is not the city app. Build this release without IDENTIPET_UPLOAD_STORE_FILE so it uses the debug key.")
        }
    })
}
${GUARD_END}
`;

/** Whether this build is the city's app, and so may use the city key. */
function isCityBuild(contents, applicationId) {
  if (applicationId !== CITY_APPLICATION_ID) return false;
  // A suffix on the release build type makes the installed id something else.
  return !/release\s*\{[^{}]*applicationIdSuffix/.test(contents);
}

/** Remove a guard block left by an earlier run. */
function withoutGuard(contents) {
  const start = contents.indexOf(GUARD_BEGIN);
  if (start === -1) return contents;
  return contents.slice(0, start).replace(/\s*$/, "\n");
}

function addReleaseSigning(contents, applicationId) {
  if (typeof applicationId !== "string" || applicationId === "") {
    throw new Error(
      "with-release-signing: no application id was given. Pass the app's android.package " +
        "so the city key is used only for the city's app.",
    );
  }

  const city = isCityBuild(contents, applicationId);
  let next = withoutGuard(contents);

  // 1. The signing config itself, added once, and only for the city's app.
  if (city && !next.includes("IDENTIPET_UPLOAD_STORE_FILE")) {
    const configs = next.indexOf("signingConfigs {");
    if (configs === -1) {
      throw new Error(
        "with-release-signing: no `signingConfigs {` block in app/build.gradle. The Expo " +
          "template has changed; update this plugin rather than shipping a debug-signed release.",
      );
    }
    next =
      next.slice(0, configs + "signingConfigs {".length) +
      RELEASE_CONFIG +
      next.slice(configs + "signingConfigs {".length);
  } else if (!city && next.includes(RELEASE_CONFIG)) {
    // A file written for the city's app before: a test app carries no city keystore reference.
    next = next.replace(RELEASE_CONFIG, "");
  }

  // 2. Point the release build type at the right key for this app.
  if (next.includes(TEMPLATE_RELEASE_SIGNING)) {
    next = next.replace(
      TEMPLATE_RELEASE_SIGNING,
      city ? OUR_RELEASE_SIGNING : DEBUG_RELEASE_SIGNING,
    );
  } else if (next.includes(OUR_RELEASE_SIGNING)) {
    if (!city) next = next.replace(OUR_RELEASE_SIGNING, DEBUG_RELEASE_SIGNING);
  } else if (next.includes(DEBUG_RELEASE_SIGNING)) {
    if (city) next = next.replace(DEBUG_RELEASE_SIGNING, OUR_RELEASE_SIGNING);
  } else {
    /*
      Loud, not silent. If the template's wording changes and this stops
      matching, the build would go on succeeding and go on signing releases
      with the debug key — a failure whose only symptom is discovered by
      somebody else, much later, when they cannot ship an update.
    */
    throw new Error(
      "with-release-signing: could not find the template's release signingConfig line. " +
        "Expo has changed app/build.gradle; update this plugin before shipping.",
    );
  }

  // 3. The guard travels with the city's release only.
  if (city) next = next.replace(/\s*$/, "\n") + GUARD_BLOCK;

  return next;
}

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (gradleConfig) => {
    if (gradleConfig.modResults.language !== "groovy") {
      throw new Error(
        "with-release-signing expects a Groovy app/build.gradle. Expo has changed the template; " +
          "update this plugin rather than leaving release builds signed with the debug key.",
      );
    }

    gradleConfig.modResults.contents = addReleaseSigning(
      gradleConfig.modResults.contents,
      config.android && config.android.package,
    );
    return gradleConfig;
  });
};

// Exported for the unit test, which is how the regex-free string surgery above
// is checked without generating an Android project.
module.exports.addReleaseSigning = addReleaseSigning;
module.exports.CITY_APPLICATION_ID = CITY_APPLICATION_ID;
