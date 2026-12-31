// Vérifie TerminalRunner avec de vrais processus (Linux). Lancer : bash tests/native/run.sh
import expo.modules.gitcrushnative.TerminalRunner
import java.io.File
import kotlin.system.exitProcess

private var failures = 0

private fun check(name: String, ok: Boolean, detail: Any? = "") {
  println((if (ok) "ok   - " else "FAIL - ") + name + (if (ok) "" else " : $detail"))
  if (!ok) failures++
}

private data class Result(val out: String, val code: Any?, val cwd: Any?, val dropped: Double, val leftovers: Any?)

private fun drain(r: TerminalRunner, key: String, timeoutMs: Long = 8000): Result {
  val out = StringBuilder()
  var dropped = 0.0
  val end = System.currentTimeMillis() + timeoutMs
  while (System.currentTimeMillis() < end) {
    val s = r.read(key) ?: break
    out.append(s["out"] as String)
    dropped += s["dropped"] as Double
    if (s["done"] == true) return Result(out.toString(), s["code"], s["cwd"], dropped, s["leftovers"])
    Thread.sleep(20)
  }
  return Result(out.toString(), "timeout", null, dropped, null)
}

private fun waitFor(r: TerminalRunner, key: String, text: String): String {
  val out = StringBuilder()
  val end = System.currentTimeMillis() + 5000
  while (System.currentTimeMillis() < end && text !in out) {
    out.append(r.read(key)?.get("out") as? String ?: break)
    Thread.sleep(20)
  }
  return out.toString()
}

/** Processus `sleep <durée>` vivants (ni zombies, ni les shells qui les citent). */
private fun alive(command: String): Int =
  (File("/proc").listFiles() ?: emptyArray()).count { d ->
    d.name.toIntOrNull() != null &&
      runCatching { File(d, "cmdline").readText().trimEnd('\u0000').replace('\u0000', ' ') == command }.getOrDefault(false) &&
      runCatching { !File(d, "stat").readText().substringAfterLast(") ").startsWith("Z") }.getOrDefault(false)
  }

fun main(args: Array<String>) {
  val base = File(args.getOrElse(0) { "/tmp/term-check" }).apply { deleteRecursively(); mkdirs() }
  val work = File(base, "repo").apply { mkdirs() }
  val shell = args.getOrElse(1) { "/bin/sh" }
  val r = TerminalRunner(shell, File(base, "home"), File(base, "tmp"), maxBuffer = 10_000, maxRunning = 2)
  val dir = work.canonicalPath

  r.start("a", "echo bonjour; echo erreur >&2", dir)
  var x = drain(r, "a")
  check("sortie standard et d'erreur, code 0", x.out == "bonjour\nerreur\n" && x.code == 0, x)

  r.start("a", "exit 3", dir)
  x = drain(r, "a")
  check("code de sortie réel", x.code == 3 && x.cwd == dir, x)

  r.start("a", "commande_qui_n_existe_pas", dir)
  x = drain(r, "a")
  check("commande inconnue : erreur explicite", x.code == 127 && "not found" in x.out, x)

  r.start("a", "mkdir -p 'sous dossier' && cd 'sous dossier'", dir)
  x = drain(r, "a")
  check("le dossier courant est rendu, espaces compris", x.cwd == "$dir/sous dossier", x)

  r.start("a", "cd /; exit 2", dir)
  x = drain(r, "a")
  check("le dossier courant est rendu même après exit", x.cwd == "/" && x.code == 2, x)

  r.start("a", "if [ 1 ; then", dir)
  x = drain(r, "a")
  check("erreur de syntaxe : la commande se termine avec une erreur", x.code != 0 && x.code != "timeout" && x.out.isNotBlank(), x)

  r.start("a", "echo \"\$#:\$1\"; printf 'é — 日本\\n'", dir)
  x = drain(r, "a")
  check("aucun argument parasite, UTF-8 intact", x.out == "0:\né — 日本\n", x)

  r.start("a", "read nom; echo salut \$nom; cat", dir)
  r.write("a", "Gourier\n")
  val first = waitFor(r, "a", "salut Gourier")
  r.write("a", "ligne\n")
  r.closeInput("a")
  x = drain(r, "a")
  check("saisie envoyée à la commande puis fin de saisie", "salut Gourier" in first && (first + x.out).contains("ligne") && x.code == 0, first to x)

  r.start("a", "echo debut; sleep 31.7 & sleep 31.7 & wait", dir)
  waitFor(r, "a", "debut")
  check("les processus tournent réellement", alive("sleep 31.7") == 2, alive("sleep 31.7"))
  val t0 = System.currentTimeMillis()
  r.stop("a")
  x = drain(r, "a")
  check("arrêt : la commande et ses enfants sont tués", alive("sleep 31.7") == 0 && x.code != 0 && x.code != "timeout", alive("sleep 31.7") to x)
  check("arrêt en moins de 2 s", System.currentTimeMillis() - t0 < 2000)

  r.start("a", "trap '' TERM; echo pret; while true; do sleep 0.2; done", dir)
  waitFor(r, "a", "pret")
  r.stop("a")
  x = drain(r, "a")
  check("un programme qui ignore TERM est tué quand même", x.code != "timeout", x)

  r.start("a", "sleep 32.9 >/dev/null 2>&1 & echo fini", dir)
  x = drain(r, "a")
  Thread.sleep(200)
  check("processus détaché : arrêté et signalé", x.leftovers == 1 && alive("sleep 32.9") == 0, x to alive("sleep 32.9"))

  r.start("a", "sh -c 'sleep 33.3' & echo lance", dir)
  x = drain(r, "a")
  Thread.sleep(200)
  check("enfant qui garde la sortie : la commande se termine avec son shell, l'enfant est arrêté", "lance" in x.out && x.code == 0 && (x.leftovers as Int) >= 1 && alive("sleep 33.3") == 0, x to alive("sleep 33.3"))

  r.start("a", "sh -c 'sleep 1.3; echo tard' & wait", dir)
  x = drain(r, "a")
  check("avec wait, la commande attend ses processus d'arrière-plan", x.out == "tard\n" && x.code == 0 && x.leftovers == 0, x)

  r.start("a", "i=0; while [ \$i -lt 5000 ]; do echo 0123456789012345678901234567890123456789; i=\$((i+1)); done; echo FIN", dir)
  Thread.sleep(1500)
  x = drain(r, "a")
  check("sortie bornée : la fin est gardée et le reste compté", x.out.length <= 20_000 && x.out.endsWith("FIN\n") && x.dropped > 100_000, x.out.length to x.dropped)

  r.start("a", "sleep 34.1", dir)
  r.start("b", "sleep 34.1", dir)
  val tooMany = runCatching { r.start("c", "true", dir) }.exceptionOrNull()?.message
  val busy = runCatching { r.start("a", "true", dir) }.exceptionOrNull()?.message
  check("limite de commandes simultanées", tooMany == "TERM_TOO_MANY", tooMany)
  check("une seule commande par session", busy == "TERM_BUSY", busy)
  r.stopAll()
  drain(r, "a"); drain(r, "b")
  check("tout arrêter", alive("sleep 34.1") == 0)

  val noDir = runCatching { r.start("a", "true", "$dir/absent") }.exceptionOrNull()?.message
  check("dossier disparu : erreur explicite", noDir == "TERM_NO_DIR", noDir)
  check("liste des commandes du PATH", "ls" in r.commands())
  check("aucun fichier temporaire laissé", File(base, "tmp").list()?.isEmpty() == true, File(base, "tmp").list()?.toList())

  println(if (failures == 0) "TOUT PASSE" else "$failures ÉCHEC(S)")
  exitProcess(if (failures == 0) 0 else 1)
}
