#!/usr/bin/env bash
# Compile TerminalRunner.kt et le vérifie avec de vrais processus (Linux + kotlinc).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
kotlinc "$root/modules/gitcrush-native/android/src/main/java/expo/modules/gitcrushnative/TerminalRunner.kt" \
  "$root/tests/native/TerminalRunnerCheck.kt" -include-runtime -d "$out/check.jar"
LC_ALL=C.UTF-8 java -jar "$out/check.jar" "$out/work" /bin/sh

# git, Node et Python : préparation depuis un faux dépôt signé, installation, exécution.
# Demande aussi gcc, gpg, dpkg-deb, zip, git et npm.
node "$root/tests/native/runtimes-e2e.mjs" "$out/e2e"
src="$root/modules/gitcrush-native/android/src/main/java/expo/modules/gitcrushnative"
kotlinc "$src/TerminalRunner.kt" "$src/RuntimeInstaller.kt" "$root/tests/native/RuntimeCheck.kt" -include-runtime -d "$out/runtime.jar"
LC_ALL=C.UTF-8 java -jar "$out/runtime.jar" "$out/e2e"
