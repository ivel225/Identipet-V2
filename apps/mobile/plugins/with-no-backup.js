const { AndroidConfig, withAndroidManifest } = require("@expo/config-plugins");

/**
 * Turn off Android Auto-Backup for the field app (`android:allowBackup="false"`).
 *
 * `expo-secure-store` excludes its Keystore-backed keys from cloud and
 * device-to-device backups, while AsyncStorage's SQLite file would otherwise be
 * copied when `allowBackup` is true. Restoring a backup onto a replacement
 * phone would therefore copy sealed queues and register shards without the key
 * that opens them, surfacing unreadable-storage warnings on first launch.
 */
module.exports = function withNoBackup(config) {
  return withAndroidManifest(config, (manifestConfig) => {
    const manifest = manifestConfig.modResults.manifest;
    manifest.$ = manifest.$ || {};
    manifest.$["xmlns:tools"] = manifest.$["xmlns:tools"] || "http://schemas.android.com/tools";

    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifestConfig.modResults);
    app.$["android:allowBackup"] = "false";

    const replace = (app.$["tools:replace"] || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (!replace.includes("android:allowBackup")) {
      replace.push("android:allowBackup");
    }
    app.$["tools:replace"] = replace.join(",");

    return manifestConfig;
  });
};
