const { withGradleProperties } = require("@expo/config-plugins");

/**
 * Give the Android build enough memory to finish a release.
 *
 * Expo's template sets `org.gradle.jvmargs=-Xmx2048m`, which is comfortable
 * for a debug build and not for a release one. A release runs R8 — whole-
 * program shrinking and optimisation — over this app's native dependencies:
 * MapLibre inside a WebView, react-native-svg, NFC, SecureStore, the image
 * picker. Two gigabytes is not enough for that, and the way it fails is
 * unhelpful:
 *
 *     FAILURE: Build failed with an exception.
 *     * What went wrong:
 *     Gradle build daemon disappeared unexpectedly (it may have been killed
 *     or may have crashed)
 *
 * There is no mention of memory anywhere in that message. The JVM is killed
 * mid-task, so it never gets to report an OutOfMemoryError, and the first
 * guess is always something else — a corrupt cache, a plugin, the machine.
 * This project lost a build to exactly that.
 *
 * ## Why a plugin rather than editing gradle.properties
 *
 * Because `android/` is generated. `expo prebuild` rewrites
 * `android/gradle.properties` from the template every time, so a hand-edited
 * value works until the next regeneration and then quietly reverts — taking
 * the release build with it, with the same unhelpful message.
 *
 * ## The number
 *
 * 6 GB, on a machine with 32. Generous rather than minimal on purpose: the
 * cost of too much is a build that reserves memory it does not use, and the
 * cost of too little is an hour of misdiagnosis. Metaspace is raised too —
 * R8 loads a great many classes, and the default is sized for a smaller
 * program than this one has become.
 */

const MEMORY = "-Xmx6g -XX:MaxMetaspaceSize=1g";

module.exports = function withBuildMemory(config) {
  return withGradleProperties(config, (gradleConfig) => {
    const existing = gradleConfig.modResults.find(
      (item) => item.type === "property" && item.key === "org.gradle.jvmargs",
    );

    if (existing) {
      existing.value = MEMORY;
    } else {
      gradleConfig.modResults.push({
        type: "property",
        key: "org.gradle.jvmargs",
        value: MEMORY,
      });
    }

    return gradleConfig;
  });
};
