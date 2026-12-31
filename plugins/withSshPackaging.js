/**
 * JSch (SSH) et jspecify livrent chacun ce fichier de métadonnées OSGi, inutile à Android :
 * sans cette exclusion, Gradle refuse d'assembler l'APK.
 */
const { withGradleProperties } = require("expo/config-plugins");

const KEY = "android.packagingOptions.excludes";
const FILE = "META-INF/versions/9/OSGI-INF/MANIFEST.MF";

module.exports = function withSshPackaging(config) {
  return withGradleProperties(config, (cfg) => {
    const item = cfg.modResults.find((x) => x.type === "property" && x.key === KEY);
    if (!item) cfg.modResults.push({ type: "property", key: KEY, value: FILE });
    else if (!item.value.split(",").includes(FILE)) item.value += `,${FILE}`;
    return cfg;
  });
};
