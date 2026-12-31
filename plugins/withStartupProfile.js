/**
 * Profil de démarrage Android (« baseline profile ») : liste le code Java/Kotlin
 * à précompiler. Sur un APK installé à la main, androidx.profileinstaller (déjà
 * présent) le transmet à Android, qui compile ce code pendant son optimisation en
 * arrière-plan (téléphone au repos et en charge). Aucun effet sur le comportement.
 */
const fs = require("fs");
const path = require("path");
const { withDangerousMod } = require("expo/config-plugins");

const PACKAGES = [
  "com/gitpush/**",
  "com/facebook/**",
  "expo/**",
  "com/swmansion/**",
  "com/reactnativecommunity/**",
  "okhttp3/**",
  "okio/**",
  "kotlin/**",
  "kotlinx/**",
];

const RULES = PACKAGES.flatMap((p) => [`HSPL${p}->**(**)**`, `L${p};`]).join("\n") + "\n";

module.exports = function withStartupProfile(config) {
  return withDangerousMod(config, [
    "android",
    (cfg) => {
      const main = path.join(cfg.modRequest.platformProjectRoot, "app", "src", "main");
      fs.mkdirSync(main, { recursive: true });
      fs.writeFileSync(path.join(main, "baseline-prof.txt"), RULES);
      return cfg;
    },
  ]);
};
