package expo.modules.gitcrushnative

import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/**
 * Met en place git, Node et Python livrés dans l'APK (préparés par ci/runtimes/fetch.mjs).
 *
 * Les programmes restent dans le dossier natif de l'application, le seul d'où Android
 * autorise à les exécuter. On reconstitue à côté l'arborescence qu'ils attendent : les
 * données sont extraites, les programmes y sont des liens. Aucune dépendance Android,
 * pour pouvoir être testé sur JVM (voir tests/native).
 */
class RuntimeInstaller(
  private val root: File,
  private val nativeDir: File,
  private val manifest: () -> InputStream?,
  private val data: () -> InputStream?,
  private val symlink: (target: String, link: String) -> Unit
) {
  class Runtime(val prefix: File, val native: File, val versions: Map<String, String>)

  /**
   * Installe si nécessaire (première ouverture, mise à jour de l'app). `null` : cet APK
   * n'a pas les programmes pour ce téléphone.
   */
  @Synchronized
  fun install(): Runtime? {
    val text = manifest()?.use { it.readBytes().toString(Charsets.UTF_8) } ?: return null
    val entries = text.lineSequence().filter { it.isNotEmpty() }.map { it.split('\t') }.toList()
    val natives = entries.filter { it[0] == "N" && it.size == 3 }
    if (!File(nativeDir, SHIM).exists()) return null
    check(natives.all { File(nativeDir, it[2]).exists() }) { "RUNTIME_INCOMPLETE" }

    val prefix = File(root, "usr")
    val stampFile = File(root, "stamp")
    // Le dossier natif change à chaque mise à jour : les liens doivent alors être refaits.
    val stamp = sha256(text) + "\n" + nativeDir.absolutePath
    val versions = entries.filter { it[0] == "V" && it.size == 3 }.associate { it[1] to it[2] }
    val runtime = Runtime(prefix, nativeDir, versions)
    if (prefix.isDirectory && stampFile.isFile && stampFile.readText() == stamp) return runtime

    stampFile.delete()
    deleteTree(prefix)
    check(prefix.mkdirs()) { "RUNTIME_NO_DIR" }
    extract(prefix)
    for (e in entries) {
      when {
        e[0] == "N" && e.size == 3 -> link(prefix, File(nativeDir, e[2]).absolutePath, e[1])
        e[0] == "S" && e.size == 3 -> link(prefix, e[2], e[1])
      }
    }
    for (e in entries) if (e[0] == "X" && e.size == 2) inside(prefix, e[1]).setExecutable(true)
    // Écrit en dernier : une installation interrompue est recommencée.
    stampFile.writeText(stamp)
    return runtime
  }

  private fun extract(prefix: File) {
    val input = data()
    checkNotNull(input) { "RUNTIME_INCOMPLETE" }
    ZipInputStream(input.buffered()).use { zip ->
      while (true) {
        val entry = zip.nextEntry ?: break
        val out = inside(prefix, entry.name)
        if (entry.isDirectory) {
          out.mkdirs()
        } else {
          out.parentFile?.mkdirs()
          out.outputStream().use { zip.copyTo(it) }
        }
      }
    }
  }

  private fun link(prefix: File, target: String, path: String) {
    require(path.isNotEmpty() && path.split('/').none { it == ".." } && !path.startsWith("/")) { "RUNTIME_BAD_PATH" }
    val link = File(prefix, path)
    link.parentFile?.mkdirs()
    link.delete()
    symlink(target, link.absolutePath)
  }

  private fun inside(prefix: File, path: String): File {
    val file = File(prefix, path).canonicalFile
    require(file.path.startsWith(prefix.canonicalPath + File.separator)) { "RUNTIME_BAD_PATH" }
    return file
  }

  /** Supprime sans jamais suivre un lien : sa cible (un dépôt, par exemple) reste intacte. */
  private fun deleteTree(file: File) {
    val parent = file.parentFile?.canonicalFile ?: return
    val here = File(parent, file.name)
    val isLink = here.canonicalFile != here.absoluteFile
    if (!isLink && here.isDirectory) here.listFiles()?.forEach { deleteTree(it) }
    here.delete()
  }

  private fun sha256(text: String): String =
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

  companion object {
    const val SHIM = "libgp_exec.so"

    /** Variables d'environnement d'une commande du terminal. */
    fun environment(runtime: Runtime, home: File, systemPath: String): Map<String, String> {
      val prefix = runtime.prefix.absolutePath
      val h = home.absolutePath
      val certificates = "$prefix/etc/tls/cert.pem"
      return mapOf(
        "PATH" to "$prefix/bin:$h/.local/bin:$h/.npm-global/bin:$systemPath",
        "PREFIX" to prefix,
        "LD_PRELOAD" to File(runtime.native, SHIM).absolutePath,
        "GITPUSH_LIB" to "$prefix/lib",
        "GITPUSH_NATIVE" to runtime.native.canonicalPath,
        "SSL_CERT_FILE" to certificates,
        "OPENSSL_CONF" to "$prefix/etc/tls/openssl.cnf",
        "GIT_EXEC_PATH" to "$prefix/libexec/git-core",
        "GIT_TEMPLATE_DIR" to "$prefix/share/git-core/templates",
        "GIT_SSL_CAINFO" to certificates,
        "GIT_CONFIG_NOSYSTEM" to "1",
        "GIT_PAGER" to "cat",
        "PAGER" to "cat",
        // Sans pseudo-terminal, aucun éditeur ne peut s'ouvrir : git garde le message proposé
        // (merge, rebase --continue) et refuse un commit sans message au lieu de bloquer.
        "GIT_EDITOR" to "true",
        "GIT_TERMINAL_PROMPT" to "0",
        "PYTHONHOME" to prefix,
        "PYTHONUNBUFFERED" to "1",
        // Les paquets installés par l'utilisateur vivent dans HOME : ils survivent aux mises à jour.
        "PIP_USER" to "1",
        "PIP_DISABLE_PIP_VERSION_CHECK" to "1",
        "npm_config_prefix" to "$h/.npm-global",
        "npm_config_cache" to "$h/.npm",
        "npm_config_script_shell" to "/system/bin/sh",
        "npm_config_update_notifier" to "false"
      )
    }
  }
}
