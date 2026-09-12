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

const OUR_RELEASE_SIGNING = `            // Signed with the city's own key when it is present on this machine;
            // see apps/mobile/plugins/with-release-signing.js.
            signingConfig project.hasProperty('IDENTIPET_UPLOAD_STORE_FILE')
                ? signingConfigs.release
                : signingConfigs.debug`;

function addReleaseSigning(contents) {
  let next = contents;

  // 1. The signing config itself, added once.
  if (!next.includes("IDENTIPET_UPLOAD_STORE_FILE")) {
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
  }

  // 2. Point the release build type at it.
  if (next.includes(TEMPLATE_RELEASE_SIGNING)) {
    next = next.replace(TEMPLATE_RELEASE_SIGNING, OUR_RELEASE_SIGNING);
  } else if (!next.includes("signingConfigs.release")) {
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

    gradleConfig.modResults.contents = addReleaseSigning(gradleConfig.modResults.contents);
    return gradleConfig;
  });
};

// Exported for the unit test, which is how the regex-free string surgery above
// is checked without generating an Android project.
module.exports.addReleaseSigning = addReleaseSigning;
