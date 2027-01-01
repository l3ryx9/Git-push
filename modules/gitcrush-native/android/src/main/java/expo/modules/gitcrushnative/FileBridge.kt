package expo.modules.gitcrushnative

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Relie l'onglet Fichiers à FileManager : accès au stockage, une seule opération longue à la fois. */
class FileBridge(private val context: () -> Context) {
  private val lock = Mutex()
  @Volatile private var job: FileManager.Job? = null

  private fun manager() = FileManager(File(context().filesDir, "repos"), volumes().map { it.first })

  /** Racines du stockage partagé : mémoire interne puis cartes SD. */
  @Suppress("DEPRECATION")
  private fun volumes(): List<Pair<File, String>> {
    val found = mutableListOf(Environment.getExternalStorageDirectory() to "internal")
    context().getExternalFilesDirs(null).filterNotNull().forEach { dir ->
      val path = dir.path.substringBefore("/Android/data/", "")
      if (path.isNotEmpty() && found.none { it.first.path == path } && Environment.isExternalStorageRemovable(dir)) {
        found.add(File(path) to "sd")
      }
    }
    return found
  }

  fun roots(): List<Map<String, String>> = volumes().map { mapOf("path" to it.first.path, "kind" to it.second) }

  /** « granted », « settings » (Android 11+, réglage système) ou « runtime » (demande classique). */
  fun access(): String = when {
    Build.VERSION.SDK_INT >= 30 -> if (Environment.isExternalStorageManager()) "granted" else "settings"
    context().checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED -> "granted"
    else -> "runtime"
  }

  fun openAccessSettings() {
    val app = Uri.parse("package:${context().packageName}")
    val intents = if (Build.VERSION.SDK_INT >= 30) listOf(
      Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, app),
      Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
    ) else listOf(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app))
    for (intent in intents) {
      try {
        context().startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return
      } catch (e: android.content.ActivityNotFoundException) {
        // Écran absent sur ce téléphone : on essaie le suivant.
      }
    }
  }

  fun progress(): Map<String, Any>? = job?.let { mapOf("files" to it.files, "bytes" to it.bytes.toDouble(), "current" to it.current) }

  fun cancel() {
    job?.cancelled = true
  }

  private inline fun <T> coded(block: () -> T): T =
    try {
      block()
    } catch (e: FileManager.Failure) {
      throw CodedException(e.code, e.message, e)
    } catch (e: IOException) {
      throw CodedException("IO", e.message, e)
    } catch (e: SecurityException) {
      throw CodedException("DENIED", e.message, e)
    }

  private suspend fun <T> io(block: (FileManager) -> T): T = withContext(Dispatchers.IO) { coded { block(manager()) } }

  /** Opération longue : suivie par progress() et annulable. */
  private suspend fun <T> long(block: (FileManager, FileManager.Job) -> T): T = lock.withLock {
    val current = FileManager.Job()
    job = current
    try {
      io { block(it, current) }
    } finally {
      job = null
    }
  }

  private fun report(r: FileManager.Report): Map<String, Any> = mapOf(
    "done" to r.done, "skipped" to r.skipped, "git" to r.git, "unsafe" to r.unsafe,
    "cancelled" to r.cancelled, "errors" to r.errors
  )

  suspend fun list(path: String) = io { fm ->
    fm.list(path).map { mapOf("name" to it.name, "dir" to it.dir, "link" to it.link, "size" to it.size.toDouble(), "mtime" to it.mtime.toDouble()) }
  }

  suspend fun createFolder(parent: String, name: String) = io { it.createFolder(parent, name) }
  suspend fun createFile(parent: String, name: String) = io { it.createFile(parent, name) }
  suspend fun rename(path: String, name: String) = io { it.rename(path, name) }
  suspend fun readText(path: String, max: Int) = io { it.readText(path, max) }
  suspend fun writeText(path: String, text: String) = io { it.writeText(path, text) }

  suspend fun transfer(sources: List<String>, destination: String, policy: String, move: Boolean) =
    long { fm, j -> report(fm.transfer(sources, destination, policy, move, j)) }

  suspend fun delete(paths: List<String>) = long { fm, j -> report(fm.delete(paths, j)) }

  suspend fun zip(sources: List<String>, destination: String, name: String) =
    long { fm, j -> report(fm.zip(sources, destination, name, j)) }

  suspend fun entries(path: String, password: String?) = long { fm, j ->
    fm.entries(path, password, j).map { mapOf("path" to it.path, "dir" to it.dir, "size" to it.size.toDouble(), "encrypted" to it.encrypted) }
  }

  suspend fun extract(path: String, destination: String, base: String, include: List<String>, policy: String, password: String?) =
    long { fm, j -> report(fm.extract(path, destination, base, include, policy, password, j)) }
}
