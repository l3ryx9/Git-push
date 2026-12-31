// Installe puis utilise le résultat de runtimes-e2e.mjs avec TerminalRunner (Linux).
import expo.modules.gitcrushnative.RuntimeInstaller
import expo.modules.gitcrushnative.TerminalRunner
import java.io.File
import java.nio.file.Files
import java.nio.file.Paths
import kotlin.system.exitProcess

private var failures = 0

private fun check(name: String, ok: Boolean, detail: Any? = "") {
  println((if (ok) "ok   - " else "FAIL - ") + name + (if (ok) "" else " : $detail"))
  if (!ok) failures++
}

private fun exec(r: TerminalRunner, command: String, dir: File): Pair<String, Any?> {
  r.start("k", command, dir.path)
  val out = StringBuilder()
  val end = System.currentTimeMillis() + 60_000
  while (System.currentTimeMillis() < end) {
    val s = r.read("k") ?: break
    out.append(s["out"] as String)
    if (s["done"] == true) return out.toString() to s["code"]
    Thread.sleep(20)
  }
  r.stop("k")
  return out.toString() to "timeout"
}

fun main(args: Array<String>) {
  val work = File(args[0]).canonicalFile
  val built = File(work, "out")
  val assets = File(built, "assets/gitpush-runtime/arm64-v8a")
  val native = File(built, "jniLibs/arm64-v8a")
  native.listFiles()!!.forEach { it.setExecutable(true) }
  val root = File(work, "device")
  var manifest = File(assets, "manifest.txt").readText()
  val installer = RuntimeInstaller(
    root = root,
    nativeDir = native,
    manifest = { manifest.byteInputStream() },
    data = { File(assets, "data.zip").inputStream() },
    symlink = { target, link -> Files.createSymbolicLink(Paths.get(link), Paths.get(target)) }
  )
  val runtime = installer.install()!!
  val prefix = runtime.prefix
  check("versions lues", runtime.versions["git"] == "1.0" && runtime.versions.containsKey("python"), runtime.versions)
  check("documentation et en-têtes exclus", !File(prefix, "include").exists() && !File(prefix, "share/man").exists())
  check("licences gardées", File(prefix, "share/doc/python/copyright").exists())
  check("APK sans les programmes : null", RuntimeInstaller(root, work, { manifest.byteInputStream() }, { null }, { _, _ -> }).install() == null)

  val home = File(work, "home")
  val project = File(work, "project").apply { mkdirs() }
  val env = RuntimeInstaller.environment(runtime, home, "/usr/bin:/bin") + ("npm_config_script_shell" to "/bin/sh")
  val runner = TerminalRunner("/bin/sh", home, File(work, "tmp"), env = { env })

  var (out, code) = exec(runner, "for p in git node npm python3 pip; do command -v \$p; done", project)
  check("les programmes livrés passent avant ceux du système", out.trim().lines().all { it.startsWith(prefix.path) } && out.trim().lines().size == 5, out)

  exec(runner, "gp-probe", project).let { out = it.first; code = it.second }
  check("programme livré : bibliothèque trouvée via LD_LIBRARY_PATH", code == 0 && out.trim() == "foo=42 LD=${prefix.path}/lib", out)

  exec(runner, "/usr/bin/env | grep -c '^LD_LIBRARY_PATH='; true", project).let { out = it.first }
  check("commande du système : pas de LD_LIBRARY_PATH", out.trim() == "0", out)

  exec(runner, "sh -c gp-probe", project).let { out = it.first }
  check("via un shell intermédiaire du système", out.contains("foo=42"), out)

  exec(
    runner,
    "git init -qb main . && git config user.name t && git config user.email t@e.invalid && echo a > a && git add a && git commit -qm un && " +
      "git checkout -qb b && echo b > b && git add b && git commit -qm deux && git checkout -q main && echo c > c && git add c && git commit -qm trois && " +
      "git merge -q b && git log -1 --format=%s",
    project
  ).let { out = it.first; code = it.second }
  check("git : commit et fusion sans éditeur", code == 0 && out.trim().endsWith("Merge branch 'b'"), out)

  exec(runner, "git commit --allow-empty", project).let { out = it.first; code = it.second }
  check("git commit sans message : refus, sans blocage", code != 0 && code != "timeout", out)

  exec(runner, "npm --version", project).let { out = it.first; code = it.second }
  check("npm démarre (script #!/usr/bin/env node)", code == 0 && Regex("\\d+\\.\\d+\\.\\d+").containsMatchIn(out), out)

  val tool = File(project, "node_modules/gp-tool/cli.js").apply { parentFile.mkdirs() }
  tool.writeText("#!/data/data/com.termux/files/usr/bin/env node\nconsole.log('outil ' + process.argv.slice(2).join(' '));\n")
  tool.setExecutable(true)
  File(project, "node_modules/.bin").mkdirs()
  Files.createSymbolicLink(File(project, "node_modules/.bin/gp-tool").toPath(), Paths.get("../gp-tool/cli.js"))
  File(project, "package.json").writeText("{\"name\":\"p\",\"version\":\"1.0.0\",\"scripts\":{\"test\":\"gp-tool un deux\"}}")
  exec(runner, "npm test", project).let { out = it.first; code = it.second }
  check("npm test lance un outil de node_modules/.bin", code == 0 && out.contains("outil un deux"), out)

  exec(runner, "node -e \"process.stdout.write(require('child_process').execFileSync('node_modules/.bin/gp-tool',['node']))\"", project).let { out = it.first }
  check("node lance lui-même un script", out.contains("outil node"), out)

  exec(runner, "pip install demo", project).let { out = it.first }
  check("pip passe par python", out.trim() == "python: ${prefix.path}/bin/pip install demo", out)

  File(project, "local.sh").writeText("#!/bin/sh\necho local\n")
  exec(runner, "./local.sh", project).let { out = it.first; code = it.second }
  check("script sans droit d'exécution : toujours refusé", code != 0 && !out.startsWith("local"), out)
  File(project, "local.sh").setExecutable(true)
  exec(runner, "./local.sh", project).let { out = it.first }
  check("script exécutable du projet", out.trim() == "local", out)

  // Réinstallation après une mise à jour : un lien créé dans le préfixe n'est jamais suivi.
  val precious = File(work, "precious").apply { mkdirs() }
  File(precious, "keep").writeText("important")
  Files.createSymbolicLink(File(prefix, "lib/elsewhere").toPath(), precious.toPath())
  File(prefix, "marker").writeText("ancien")
  installer.install()
  check("déjà installé : rien n'est refait", File(prefix, "marker").exists())
  manifest += "V\tnouveau\t2\n"
  installer.install()
  check("nouvelle version : réinstallé", !File(prefix, "marker").exists() && File(prefix, "bin/git").exists())
  check("la cible d'un lien n'est pas supprimée", File(precious, "keep").readText() == "important")

  manifest = "N\t../evil\tlibgp_exec.so\n"
  check("chemin qui sort du préfixe refusé", runCatching { installer.install() }.isFailure)

  runner.stopAll()
  println(if (failures == 0) "Tout passe." else "$failures échec(s)")
  exitProcess(if (failures == 0) 0 else 1)
}
