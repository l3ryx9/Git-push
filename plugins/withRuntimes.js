/**
 * Ajoute à l'APK git, Node et Python préparés par ci/runtimes/fetch.mjs (dossier
 * runtime-build/). Sans ce dossier, le greffon ne change rien.
 */
const fs = require("fs");
const path = require("path");
const { withAppBuildGradle, withDangerousMod, withGradleProperties } = require("expo/config-plugins");

const built = (projectRoot) => path.join(projectRoot, "runtime-build");
const present = (projectRoot) => fs.existsSync(path.join(built(projectRoot), "jniLibs"));

module.exports = function withRuntimes(config) {
  config = withDangerousMod(config, [
    "android",
    (cfg) => {
      const { projectRoot, platformProjectRoot } = cfg.modRequest;
      if (present(projectRoot)) {
        const main = path.join(platformProjectRoot, "app", "src", "main");
        for (const dir of ["jniLibs", "assets"]) fs.cpSync(path.join(built(projectRoot), dir), path.join(main, dir), { recursive: true });
      }
      return cfg;
    },
  ]);
  // Les programmes doivent être extraits sur le téléphone pour pouvoir être exécutés.
  config = withGradleProperties(config, (cfg) => {
    if (present(cfg.modRequest.projectRoot)) {
      cfg.modResults = cfg.modResults.filter((item) => item.key !== "expo.useLegacyPackaging");
      cfg.modResults.push({ type: "property", key: "expo.useLegacyPackaging", value: "true" });
    }
    return cfg;
  });
  return withAppBuildGradle(config, (cfg) => {
    const marker = "// git-push-runtimes";
    if (present(cfg.modRequest.projectRoot) && !cfg.modResults.contents.includes(marker)) {
      // Gradle ne doit pas retoucher ces binaires.
      cfg.modResults.contents += `\n${marker}\nandroid { packagingOptions { jniLibs { keepDebugSymbols.add("**/libgp_*.so") } } }\n`;
    }
    return cfg;
  });
};
