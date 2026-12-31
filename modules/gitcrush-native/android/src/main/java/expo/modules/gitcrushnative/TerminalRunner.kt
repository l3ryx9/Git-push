package expo.modules.gitcrushnative

import java.io.File
import java.io.IOException
import java.io.InputStreamReader
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Exécute les commandes du terminal avec le shell du système, chacune dans son propre
 * processus. Sans root : la commande a exactement les droits de l'application.
 *
 * Il n'y a pas de pseudo-terminal : les programmes plein écran (vi, top…) ne sont pas
 * pris en charge. Aucune dépendance Android, pour pouvoir être testé sur JVM
 * (voir tests/native).
 */
class TerminalRunner(
  private val shell: String,
  private val home: File,
  private val tmp: File,
  private val maxBuffer: Int = 200_000,
  private val maxRunning: Int = 4,
  /** Variables ajoutées à chaque commande (git, Node, Python). */
  private val env: () -> Map<String, String> = { emptyMap() }
) {
  private class Run(val token: String, val process: Process, val cwdFile: File, val pidFile: File) {
    val pending = StringBuilder()
    var dropped = 0L
    @Volatile var eof = false
    @Volatile var exitCode: Int? = null
    @Volatile var cwd: String? = null
    @Volatile var exitedAt = 0L

    /**
     * La commande se termine avec son shell. Un processus d'arrière-plan peut garder la
     * sortie ouverte : on ne l'attend qu'un court instant (il sera arrêté et signalé).
     */
    val done: Boolean get() = exitCode != null && (eof || System.currentTimeMillis() - exitedAt > OUTPUT_GRACE_MS)
  }

  private val runs = ConcurrentHashMap<String, Run>()

  /** Démarre `command` dans `cwd`. Les erreurs ont un code stable (TERM_…). */
  @Synchronized
  fun start(key: String, command: String, cwd: String) {
    check(runs[key]?.done != false) { "TERM_BUSY" }
    check(runs.values.count { !it.done } < maxRunning) { "TERM_TOO_MANY" }
    val dir = File(cwd)
    require(dir.isDirectory) { "TERM_NO_DIR" }
    home.mkdirs()
    tmp.mkdirs()

    val token = UUID.randomUUID().toString()
    val cwdFile = File(tmp, "$token.cwd")
    val pidFile = File(tmp, "$token.pid")
    // La commande est passée en argument : elle n'est jamais recollée dans le script.
    val builder = ProcessBuilder(shell, "-c", WRAPPER, "sh", command).directory(dir).redirectErrorStream(true)
    builder.environment().apply {
      put("HOME", home.path)
      put("TMPDIR", tmp.path)
      put("TERM", "xterm-256color")
      putAll(env())
      put(MARKER, token)
      put("GITPUSH_CWD_FILE", cwdFile.path)
      put("GITPUSH_PID_FILE", pidFile.path)
    }
    val run = Run(token, builder.start(), cwdFile, pidFile)
    runs[key] = run

    daemon("term-out") {
      try {
        InputStreamReader(run.process.inputStream, Charsets.UTF_8).use { reader ->
          val chunk = CharArray(4096)
          while (true) {
            val n = reader.read(chunk)
            if (n < 0) break
            append(run, chunk, n)
          }
        }
      } catch (_: IOException) {
        // Flux fermé par l'arrêt du processus.
      } finally {
        run.eof = true
      }
    }
    daemon("term-wait") {
      val code = run.process.waitFor()
      run.cwd = runCatching { run.cwdFile.readText().trimEnd('\n') }.getOrNull()?.takeIf { it.isNotEmpty() }
      run.exitedAt = System.currentTimeMillis()
      run.exitCode = code
    }
  }

  /**
   * Rend la sortie produite depuis le dernier appel et l'état de la commande.
   * Une fois `done` rendu, la commande est oubliée. `null` : aucune commande pour `key`.
   */
  fun read(key: String): Map<String, Any?>? {
    val run = runs[key] ?: return null
    val done = run.done
    val out: String
    val dropped: Long
    synchronized(run.pending) {
      out = run.pending.toString()
      run.pending.setLength(0)
      dropped = run.dropped
      run.dropped = 0
    }
    var leftovers = 0
    if (done) {
      // Processus d'arrière-plan détachés de la sortie : on ne les laisse pas tourner sans le dire.
      val alive = family(run)
      leftovers = alive.size
      signal(alive, "KILL")
      runs.remove(key, run)
      run.cwdFile.delete()
      run.pidFile.delete()
    }
    return mapOf(
      "out" to out,
      "dropped" to dropped.toDouble(),
      "done" to done,
      "code" to (if (done) run.exitCode else null),
      "cwd" to (if (done) run.cwd else null),
      "leftovers" to leftovers
    )
  }

  /** Envoie du texte à l'entrée de la commande en cours. */
  fun write(key: String, text: String): Boolean {
    val run = runs[key] ?: return false
    return try {
      run.process.outputStream.write(text.toByteArray(Charsets.UTF_8))
      run.process.outputStream.flush()
      true
    } catch (_: IOException) {
      false
    }
  }

  /** Fin de saisie (équivalent de Ctrl-D). */
  fun closeInput(key: String) {
    runCatching { runs[key]?.process?.outputStream?.close() }
  }

  /** Arrête la commande et tous les processus qu'elle a lancés. Bloque jusqu'à 1 s. */
  fun stop(key: String) {
    val run = runs[key] ?: return
    signal(family(run), "TERM")
    var waited = 0
    while (waited < 700 && family(run).isNotEmpty()) {
      Thread.sleep(50)
      waited += 50
    }
    signal(family(run), "KILL")
    run.process.destroy()
  }

  fun stopAll() {
    runs.keys.toList().forEach { stop(it) }
  }

  /** Noms des commandes présentes dans le PATH (pour la complétion). */
  fun commands(): List<String> =
    (env()["PATH"] ?: System.getenv("PATH") ?: "")
      .split(':')
      .flatMap { File(it).list()?.toList() ?: emptyList() }
      .distinct()
      .sorted()

  private fun append(run: Run, chunk: CharArray, n: Int) {
    synchronized(run.pending) {
      run.pending.append(chunk, 0, n)
      val excess = run.pending.length - maxBuffer
      if (excess > 0) {
        // Mémoire bornée : on garde la fin et on compte ce qui est perdu.
        run.pending.delete(0, excess)
        run.dropped += excess
      }
    }
  }

  /**
   * Processus vivants de cette commande : ceux qui portent son marqueur
   * d'environnement, le shell lui-même, et tous leurs descendants.
   */
  private fun family(run: Run): Set<Int> {
    val marker = "$MARKER=${run.token}"
    val parents = HashMap<Int, Int>()
    val found = HashSet<Int>()
    for (dir in File("/proc").listFiles() ?: emptyArray()) {
      val pid = dir.name.toIntOrNull() ?: continue
      // /proc/<pid>/stat : « pid (nom) état ppid … » ; un zombie (état Z) est déjà terminé.
      val stat = runCatching { File(dir, "stat").readText().substringAfterLast(") ").split(' ') }.getOrNull() ?: continue
      if (stat.size < 2 || stat[0] == "Z") continue
      parents[pid] = stat[1].toIntOrNull() ?: continue
      val marked = runCatching { File(dir, "environ").readText().split('\u0000').contains(marker) }.getOrDefault(false)
      if (marked) found.add(pid)
    }
    if (run.exitCode == null) {
      runCatching { run.pidFile.readText().trim().toInt() }.getOrNull()?.let { if (it in parents) found.add(it) }
    }
    var grew = true
    while (grew) {
      grew = false
      for ((pid, parent) in parents) if (parent in found && found.add(pid)) grew = true
    }
    return found
  }

  private fun signal(pids: Set<Int>, name: String) {
    if (pids.isEmpty()) return
    // Les identifiants sont des entiers lus dans /proc : rien à échapper.
    runCatching {
      ProcessBuilder(shell, "-c", "kill -$name ${pids.joinToString(" ")} 2>/dev/null").start().waitFor()
    }
  }

  private fun daemon(name: String, block: () -> Unit) {
    Thread(block, name).apply { isDaemon = true }.start()
  }

  private companion object {
    const val MARKER = "GITPUSH_RUN"
    const val OUTPUT_GRACE_MS = 400L

    /** Note le numéro du shell, puis le dossier courant à la sortie, et exécute la commande. */
    const val WRAPPER =
      "echo \$\$ > \"\$GITPUSH_PID_FILE\"\n" +
        "trap 'pwd > \"\$GITPUSH_CWD_FILE\"' EXIT\n" +
        "__gp=\"\$1\"; set --\n" +
        "eval \"\$__gp\""
  }
}
