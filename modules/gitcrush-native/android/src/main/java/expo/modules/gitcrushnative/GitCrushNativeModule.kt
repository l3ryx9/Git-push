package expo.modules.gitcrushnative

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.app.StatusBarManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import java.io.File
import java.io.IOException
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class GitCrushNativeModule : Module() {

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context is not available")

  // Terminal : commandes réelles avec le shell d'Android, sans root (voir TerminalRunner).
  // git, Node et Python livrés dans l'APK, s'il en contient pour ce téléphone.
  private val runtimeInstaller by lazy {
    fun asset(name: String) = Build.SUPPORTED_ABIS.firstNotNullOfOrNull { abi ->
      runCatching { context.assets.open("gitpush-runtime/$abi/$name") }.getOrNull()
    }
    RuntimeInstaller(
      root = File(context.filesDir, "gitpush-runtime"),
      nativeDir = File(context.applicationInfo.nativeLibraryDir),
      manifest = { asset("manifest.txt") },
      data = { asset("data.zip") },
      symlink = { target, link -> Os.symlink(target, link) }
    )
  }
  @Volatile private var runtime: RuntimeInstaller.Runtime? = null
  // Après un échec, une commande ne relance pas l'installation (l'écran, lui, réessaie).
  @Volatile private var runtimeFailed = false

  private fun prepareRuntime(): RuntimeInstaller.Runtime? =
    runtime ?: try {
      runtimeInstaller.install().also { runtime = it }
    } catch (e: Exception) {
      runtimeFailed = true
      throw e
    }

  private val terminalHolder = lazy {
    val home = File(context.filesDir, "terminal-home")
    TerminalRunner(
      shell = "/system/bin/sh",
      home = home,
      tmp = File(context.cacheDir, "terminal"),
      env = {
        runtime?.let { RuntimeInstaller.environment(it, home, System.getenv("PATH") ?: "/system/bin") } ?: emptyMap()
      }
    )
  }
  private val terminal: TerminalRunner by terminalHolder

  // Onglet Fichiers : copier, déplacer, archives (voir FileManager).
  private val files = FileBridge { context }

  private fun linkTarget(path: String): String? = try {
    if (OsConstants.S_ISLNK(Os.lstat(path).st_mode)) Os.readlink(path) else null
  } catch (e: ErrnoException) {
    null // absent : ce n'est pas un lien
  }

  private fun removeTree(file: File) {
    val link = linkTarget(file.path) != null
    if (!link && file.isDirectory) {
      (file.listFiles() ?: throw IOException("Cannot read ${file.path}")).forEach { removeTree(it) }
    }
    if (!file.delete() && (link || file.exists())) throw IOException("Cannot delete ${file.path}")
  }

  override fun definition() = ModuleDefinition {
    Name("GitCrushNative")

    // Chrono du démarrage (écran Maintenance).
    Function("msSinceProcessStart") {
      (SystemClock.elapsedRealtime() - android.os.Process.getStartElapsedRealtime()).toDouble()
    }

    // ── Service d'accessibilité (synchro à l'ouverture / fermeture d'autres applications) ──
    Function("isAccessibilityEnabled") { isAccessibilityServiceEnabled() }

    Function("openAccessibilitySettings") { openAccessibilitySettings() }

    Function("getWatchRules") { NativePrefs.rulesJson(context) }

    Function("setWatchRules") { json: String -> NativePrefs.setRulesJson(context, json) }

    AsyncFunction("getLaunchableApps") { listLaunchableApps() }

    // Aperçu web : un lien symbolique du dépôt ne doit pas mener aux fichiers privés de l'app.
    Function("realPath") { path: String -> java.io.File(path).canonicalPath }

    // Liens symboliques des dépôts (créés par le git du terminal) : les reconnaître pour ne
    // pas les suivre, et supprimer un dossier sans toucher à ce que ses liens désignent.
    Function("linkTarget") { path: String -> linkTarget(path) }

    AsyncFunction("removeTree") { path: String -> removeTree(File(path)) }

    // Infos d'un chemin sans parcourir le contenu des dossiers (taille 0 pour un dossier).
    // Même date que expo-file-system, pour que les index Git existants restent valables.
    AsyncFunction("statPath") { path: String ->
      val file = File(path)
      if (!file.exists()) null
      else mapOf(
        "isDirectory" to file.isDirectory,
        "size" to if (file.isDirectory) 0.0 else file.length().toDouble(),
        "modificationTime" to 0.001 * file.lastModified()
      )
    }

    // ── Tuile des Réglages rapides et widget ──
    AsyncFunction("requestAddTile") { promise: Promise -> requestAddTile(promise) }

    Function("requestPinWidget") { requestPinWidget() }

    // Clé des liens de synchronisation internes (audit AUDIT-003).
    Function("getSyncKey") { NativePrefs.syncKey(context) }

    Function("setWidgetStatus") { timestampMs: Double, ok: Boolean ->
      NativePrefs.setLastSync(context, timestampMs.toLong(), ok)
      SyncWidgetProvider.updateAll(context)
    }

    // ── Terminal ──
    // Sur son propre fil : la première installation dure plusieurs secondes et ne doit pas
    // bloquer les autres appels natifs.
    AsyncFunction("terminalPrepare") { promise: Promise ->
      Thread {
        try {
          promise.resolve(mapOf("versions" to prepareRuntime()?.versions))
        } catch (e: Exception) {
          promise.reject("TERM_RUNTIME", e.message, e)
        }
      }.start()
    }

    AsyncFunction("terminalStart") { key: String, command: String, cwd: String ->
      // Un échec d'installation est signalé par terminalPrepare : le shell reste utilisable.
      if (!runtimeFailed) runCatching { prepareRuntime() }
      terminal.start(key, command, cwd)
    }

    Function("terminalRead") { key: String -> terminal.read(key) }

    AsyncFunction("terminalWrite") { key: String, text: String -> terminal.write(key, text) }

    AsyncFunction("terminalCloseInput") { key: String -> terminal.closeInput(key) }

    AsyncFunction("terminalStop") { key: String -> terminal.stop(key) }

    AsyncFunction("terminalCommands") { terminal.commands() }

    OnDestroy { if (terminalHolder.isInitialized()) terminal.stopAll() }

    // ── Git sur SSH (GitSsh.java) : hors du fil partagé, un clone peut durer longtemps ──
    AsyncFunction("sshGenerateKey") Coroutine { comment: String ->
      withContext(Dispatchers.IO) {
        ssh {
          val pair = GitSsh.generateKey(comment)
          mapOf("privateKey" to pair[0], "publicKey" to pair[1])
        }
      }
    }

    AsyncFunction("sshHostKey") Coroutine { host: String, port: Int ->
      withContext(Dispatchers.IO) {
        ssh {
          val key = GitSsh.hostKey(host, port)
          mapOf(
            "key" to Base64.encodeToString(key, Base64.NO_WRAP),
            "type" to GitSsh.keyType(key),
            "fingerprint" to GitSsh.fingerprint(key),
          )
        }
      }
    }

    AsyncFunction("sshExec") Coroutine { host: String, port: Int, user: String, privateKey: String, serverKey: String, command: String, request: String? ->
      withContext(Dispatchers.IO) {
        ssh {
          val answer = GitSsh.exec(
            host, port, user, privateKey, Base64.decode(serverKey, Base64.NO_WRAP), command,
            request?.let { Base64.decode(it, Base64.NO_WRAP) },
          )
          Base64.encodeToString(answer, Base64.NO_WRAP)
        }
      }
    }

    // ── Gestionnaire de fichiers ──
    Function("fmAccess") { files.access() }
    Function("fmOpenAccessSettings") { files.openAccessSettings() }
    Function("fmRoots") { files.roots() }
    Function("fmProgress") { files.progress() }
    Function("fmCancel") { files.cancel() }
    AsyncFunction("fmList") Coroutine { path: String -> files.list(path) }
    AsyncFunction("fmCreateFolder") Coroutine { parent: String, name: String -> files.createFolder(parent, name) }
    AsyncFunction("fmCreateFile") Coroutine { parent: String, name: String -> files.createFile(parent, name) }
    AsyncFunction("fmRename") Coroutine { path: String, name: String -> files.rename(path, name) }
    AsyncFunction("fmReadText") Coroutine { path: String, max: Int -> files.readText(path, max) }
    AsyncFunction("fmWriteText") Coroutine { path: String, text: String -> files.writeText(path, text) }
    AsyncFunction("fmTransfer") Coroutine { sources: List<String>, destination: String, policy: String, move: Boolean ->
      files.transfer(sources, destination, policy, move)
    }
    AsyncFunction("fmDelete") Coroutine { paths: List<String> -> files.delete(paths) }
    AsyncFunction("fmZip") Coroutine { sources: List<String>, destination: String, name: String -> files.zip(sources, destination, name) }
    AsyncFunction("fmEntries") Coroutine { path: String, password: String? -> files.entries(path, password) }
    AsyncFunction("fmExtract") Coroutine { path: String, destination: String, base: String, include: List<String>, policy: String, password: String? ->
      files.extract(path, destination, base, include, policy, password)
    }

    // ── HTTP sans vérification SSL (par dépôt) ──
    AsyncFunction("httpRequest") { url: String, method: String, headers: Map<String, String>, bodyBase64: String, insecure: Boolean ->
      Http.request(url, method, headers, bodyBase64, insecure)
    }
  }

  private inline fun <T> ssh(block: () -> T): T =
    try {
      block()
    } catch (e: GitSsh.SshException) {
      throw CodedException(e.code, e.message, e)
    }

  private fun isAccessibilityServiceEnabled(): Boolean {
    val enabled = Settings.Secure.getString(
      context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
    ) ?: return false
    val me = ComponentName(context, WatchAccessibilityService::class.java)
    val full = me.flattenToString()
    val short = me.flattenToShortString()
    return enabled.split(':').any { it.equals(full, ignoreCase = true) || it.equals(short, ignoreCase = true) }
  }

  private fun openAccessibilitySettings() {
    val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
  }

  @Suppress("DEPRECATION")
  private fun listLaunchableApps(): List<Map<String, String>> {
    val ctx = context
    val pm = ctx.packageManager
    val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    val infos = if (Build.VERSION.SDK_INT >= 33) {
      pm.queryIntentActivities(query, PackageManager.ResolveInfoFlags.of(0L))
    } else {
      pm.queryIntentActivities(query, 0)
    }
    return infos
      .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
      .filter { it.first != ctx.packageName }
      .distinctBy { it.first }
      .sortedBy { it.second.lowercase() }
      .map { mapOf("pkg" to it.first, "label" to it.second) }
  }

  private fun requestAddTile(promise: Promise) {
    if (Build.VERSION.SDK_INT < 33) {
      promise.resolve(-1) // à ajouter manuellement dans les Réglages rapides
      return
    }
    try {
      val ctx = context
      val manager = ctx.getSystemService(StatusBarManager::class.java)
      manager.requestAddTileService(
        ComponentName(ctx, SyncTileService::class.java),
        ctx.getString(R.string.gitcrush_tile_label),
        Icon.createWithResource(ctx, R.drawable.gitcrush_ic_sync),
        ctx.mainExecutor
      ) { code -> promise.resolve(code) }
    } catch (e: Exception) {
      promise.reject("ERR_ADD_TILE", e.message, e)
    }
  }

  private fun requestPinWidget(): Boolean {
    val ctx = context
    val manager = AppWidgetManager.getInstance(ctx)
    // requestPinAppWidget existe à partir d'Android 8 (API 26).
    return if (Build.VERSION.SDK_INT >= 26 && manager.isRequestPinAppWidgetSupported) {
      manager.requestPinAppWidget(ComponentName(ctx, SyncWidgetProvider::class.java), null, null)
    } else {
      false
    }
  }
}
