package expo.modules.gitcrushnative;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import me.zhanghai.android.libarchive.Archive;
import me.zhanghai.android.libarchive.ArchiveEntry;
import me.zhanghai.android.libarchive.ArchiveException;

/**
 * Gestionnaire de fichiers : lister, copier, déplacer, supprimer, renommer, archives
 * (lecture par libarchive : ZIP, RAR, RAR5, 7z, TAR compressé ou non…).
 * Aucune dépendance Android, pour pouvoir être testé sur un ordinateur.
 *
 * Règles valables pour toutes les opérations :
 *  - rien hors du stockage partagé et du dossier des dépôts ;
 *  - un lien symbolique n'est jamais suivi ;
 *  - dans un dépôt, « .git » n'est ni listé, ni écrit, ni copié ;
 *  - le dossier d'un dépôt lui-même ne se renomme et ne se supprime que dans l'onglet Dépôts.
 */
public final class FileManager {
  public static final String REPLACE = "replace";
  public static final String KEEP = "keep";
  public static final String SKIP = "skip";

  private static final int MAX_ENTRIES = 200_000;
  private static final long FREE_MARGIN = 32L << 20;

  /** Erreur avec un code que l'écran traduit. */
  public static final class Failure extends IOException {
    public final String code;

    Failure(String code, String detail) {
      super(detail);
      this.code = code;
    }
  }

  /** Avancement d'une opération longue, lu par l'écran, qui peut l'annuler. */
  public static final class Job {
    public volatile int files;
    public volatile long bytes;
    public volatile String current = "";
    public volatile boolean cancelled;
  }

  /** Bilan d'une opération. */
  public static final class Report {
    /** Fichiers copiés, déplacés ou extraits ; éléments supprimés. */
    public int done;
    /** Laissés de côté parce qu'ils existaient déjà. */
    public int skipped;
    /** Éléments « .git » laissés de côté. */
    public int git;
    /** Liens, fichiers spéciaux et chemins dangereux ignorés. */
    public int unsafe;
    public boolean cancelled;
    public final List<String> errors = new ArrayList<>();
  }

  /** Élément d'un dossier. */
  public static final class Node {
    public final String name;
    public final boolean dir;
    public final boolean link;
    public final long size;
    public final long mtime;

    Node(String name, boolean dir, boolean link, long size, long mtime) {
      this.name = name;
      this.dir = dir;
      this.link = link;
      this.size = size;
      this.mtime = mtime;
    }
  }

  /** Élément d'une archive. */
  public static final class Item {
    public final String path;
    public final boolean dir;
    public final long size;
    public final boolean encrypted;

    Item(String path, boolean dir, long size, boolean encrypted) {
      this.path = path;
      this.dir = dir;
      this.size = size;
      this.encrypted = encrypted;
    }
  }

  private final File repos;
  private final List<File> roots = new ArrayList<>();

  public FileManager(File repos, List<File> storage) throws IOException {
    this.repos = repos.getCanonicalFile();
    for (File root : storage) roots.add(root.getCanonicalFile());
  }

  // ─── Règles ────────────────────────────────────────────────────────────────

  private static boolean within(File file, File root) {
    String p = file.getPath();
    String r = root.getPath();
    return p.equals(r) || p.startsWith(r + "/");
  }

  private boolean inRepos(File file) {
    return within(file, repos);
  }

  /** Dépôt qui contient ce chemin, ou null. */
  private File repoOf(File file) {
    for (File x = file; x != null; x = x.getParentFile()) {
      if (repos.equals(x.getParentFile())) return x;
    }
    return null;
  }

  private boolean isGit(File file) {
    if (!inRepos(file)) return false;
    for (File x = file; x != null && !x.equals(repos); x = x.getParentFile()) {
      if (x.getName().equalsIgnoreCase(".git")) return true;
    }
    return false;
  }

  /** Racine d'un stockage, dossier des dépôts ou dépôt lui-même. */
  private boolean isFixed(File file) {
    return file.equals(repos) || repos.equals(file.getParentFile()) || roots.contains(file);
  }

  /** Chemin autorisé. Le dernier composant n'est pas suivi : un lien reste lui-même. */
  private File guard(String path) throws IOException {
    if (path == null || !path.startsWith("/") || path.indexOf('\0') >= 0) throw new Failure("DENIED", String.valueOf(path));
    File file = new File(path);
    String name = file.getName();
    File parent = file.getParentFile();
    File resolved =
        parent == null || name.equals(".") || name.equals("..")
            ? file.getCanonicalFile()
            : new File(parent.getCanonicalFile(), name);
    boolean allowed = inRepos(resolved);
    for (File root : roots) allowed |= within(resolved, root);
    if (!allowed) throw new Failure("DENIED", path);
    return resolved;
  }

  private static boolean isLink(File file) throws IOException {
    File parent = file.getParentFile();
    File here = parent == null ? file : new File(parent.getCanonicalFile(), file.getName());
    return !here.getCanonicalFile().equals(here.getAbsoluteFile());
  }

  private static boolean present(File file) throws IOException {
    return file.exists() || isLink(file);
  }

  /** Fichier ou dossier qu'on a le droit de déplacer, renommer ou supprimer. */
  private File movable(String path) throws IOException {
    File file = guard(path);
    if (isFixed(file)) throw new Failure("PROTECTED", path);
    if (isGit(file)) throw new Failure("GIT", path);
    if (!present(file)) throw new Failure("MISSING", path);
    return file;
  }

  /** Dossier dans lequel on a le droit d'écrire. */
  private File folder(String path) throws IOException {
    File dir = guard(path);
    if (isLink(dir) || !dir.isDirectory()) throw new Failure("NOT_DIR", path);
    if (dir.equals(repos)) throw new Failure("PROTECTED", path);
    if (isGit(dir)) throw new Failure("GIT", path);
    return dir;
  }

  private File regular(String path) throws IOException {
    File file = guard(path);
    if (isGit(file)) throw new Failure("GIT", path);
    if (isLink(file) || !file.isFile()) throw new Failure("MISSING", path);
    return file;
  }

  private void checkName(String name, File parent) throws Failure {
    if (name == null || name.isEmpty() || name.equals(".") || name.equals("..") || name.indexOf('/') >= 0
        || name.indexOf('\0') >= 0 || name.getBytes(StandardCharsets.UTF_8).length > 255) {
      throw new Failure("BAD_NAME", String.valueOf(name));
    }
    if (inRepos(parent) && name.equalsIgnoreCase(".git")) throw new Failure("GIT", name);
  }

  private static void check(Job job) throws Failure {
    if (job.cancelled) throw new Failure("CANCELLED", "");
  }

  private static Failure cancelledOrNull(IOException e) {
    return e instanceof Failure && ((Failure) e).code.equals("CANCELLED") ? (Failure) e : null;
  }

  private static File unique(File dir, String name, boolean isDir) throws IOException {
    String base = name;
    String ext = "";
    if (!isDir) {
      int dot = name.toLowerCase(java.util.Locale.ROOT).lastIndexOf(".tar.");
      if (dot <= 0) dot = name.lastIndexOf('.');
      if (dot > 0) {
        base = name.substring(0, dot);
        ext = name.substring(dot);
      }
    }
    for (int n = 1; ; n++) {
      File file = new File(dir, base + " (" + n + ")" + ext);
      if (!present(file)) return file;
    }
  }

  /** Écrit à côté puis renomme : un échec ne laisse ni fichier tronqué ni ancien fichier abîmé. */
  private static void commit(File tmp, File target) throws IOException {
    if (tmp.renameTo(target)) return;
    if (target.isFile() && target.delete() && tmp.renameTo(target)) return;
    throw new IOException("WRITE " + target.getName());
  }

  private static File tempFor(File target) throws IOException {
    return File.createTempFile(".gp", ".part", target.getParentFile());
  }

  // ─── Dossiers ──────────────────────────────────────────────────────────────

  public List<Node> list(String path) throws IOException {
    File dir = guard(path);
    if (isLink(dir)) throw new Failure("DENIED", path);
    File[] children = dir.listFiles();
    if (children == null) throw new Failure(dir.isDirectory() ? "UNREADABLE" : "NOT_DIR", path);
    boolean repo = inRepos(dir);
    List<Node> out = new ArrayList<>(children.length);
    for (File child : children) {
      if (repo && child.getName().equalsIgnoreCase(".git")) continue;
      boolean link = isLink(child) || !child.exists();
      boolean isDir = !link && child.isDirectory();
      out.add(new Node(child.getName(), isDir, link, isDir || link ? 0 : child.length(), child.lastModified()));
    }
    return out;
  }

  public void createFolder(String parent, String name) throws IOException {
    File dir = folder(parent);
    checkName(name, dir);
    File target = new File(dir, name);
    if (present(target)) throw new Failure("EXISTS", name);
    if (!target.mkdir()) throw new Failure("WRITE", name);
  }

  public void createFile(String parent, String name) throws IOException {
    File dir = folder(parent);
    checkName(name, dir);
    File target = new File(dir, name);
    if (present(target)) throw new Failure("EXISTS", name);
    if (!target.createNewFile()) throw new Failure("WRITE", name);
  }

  public void rename(String path, String name) throws IOException {
    File file = movable(path);
    File parent = file.getParentFile();
    checkName(name, parent);
    if (name.equals(file.getName())) return;
    File target = new File(parent, name);
    String[] names = parent.list();
    if (names != null && Arrays.asList(names).contains(name)) throw new Failure("EXISTS", name);
    if (name.equalsIgnoreCase(file.getName())) {
      // Casse seule : le stockage partagé ne distingue pas les majuscules, on passe par un autre nom.
      File step = new File(parent, ".gp-rename-" + System.nanoTime());
      if (!file.renameTo(step)) throw new Failure("WRITE", name);
      if (!step.renameTo(target)) {
        step.renameTo(file);
        throw new Failure("WRITE", name);
      }
      return;
    }
    if (present(target)) throw new Failure("EXISTS", name);
    if (!file.renameTo(target)) throw new Failure("WRITE", name);
  }

  // ─── Copier, déplacer ──────────────────────────────────────────────────────

  private long sizeOf(File file, Job job) throws IOException {
    check(job);
    if (isLink(file)) return 0;
    if (file.isFile()) return file.length();
    long total = 0;
    File[] children = file.listFiles();
    if (children != null) for (File child : children) total += sizeOf(child, job);
    return total;
  }

  public Report transfer(List<String> sources, String destination, String policy, boolean move, Job job)
      throws IOException {
    File dest = folder(destination);
    List<File> from = new ArrayList<>();
    for (String source : sources) {
      File file = move ? movable(source) : guard(source);
      if (!move) {
        if (isGit(file)) throw new Failure("GIT", source);
        if (file.equals(repos) || roots.contains(file)) throw new Failure("PROTECTED", source);
        if (!present(file)) throw new Failure("MISSING", source);
      }
      if (!isLink(file) && file.isDirectory() && within(dest, file)) throw new Failure("INTO_ITSELF", file.getName());
      from.add(file);
    }
    Report report = new Report();
    try {
      // Place disponible. Un déplacement à l'intérieur d'un même espace n'en consomme pas.
      long need = 0;
      for (File file : from) {
        if (!(move && inRepos(file) == inRepos(dest))) need += sizeOf(file, job);
      }
      if (need > 0 && need > dest.getUsableSpace()) throw new Failure("NO_SPACE", "");
      for (File source : from) {
        File target = new File(dest, source.getName());
        if (target.equals(source)) {
          if (move) continue;
          target = unique(dest, source.getName(), source.isDirectory());
        } else if (KEEP.equals(policy) && present(target)) {
          target = unique(dest, source.getName(), source.isDirectory());
        }
        transferOne(source, target, policy, move, job, report);
      }
    } catch (Failure e) {
      if (cancelledOrNull(e) == null) throw e;
      report.cancelled = true;
    }
    return report;
  }

  private boolean containsGit(File file) throws IOException {
    if (file.getName().equalsIgnoreCase(".git")) return true;
    if (isLink(file) || !file.isDirectory()) return false;
    File[] children = file.listFiles();
    if (children != null) for (File child : children) if (containsGit(child)) return true;
    return false;
  }

  /** Vrai si tout a été transféré (un déplacement peut alors retirer la source). */
  private boolean transferOne(File source, File target, String policy, boolean move, Job job, Report report)
      throws IOException {
    check(job);
    job.current = source.getName();
    if (isLink(source) || (!source.isDirectory() && !source.isFile())) {
      report.unsafe++;
      return false;
    }
    if ((inRepos(source) || inRepos(target)) && source.getName().equalsIgnoreCase(".git")) {
      report.git++;
      return false;
    }
    boolean exists = present(target);
    if (exists && (isLink(target) || target.isDirectory() != source.isDirectory())) {
      if (SKIP.equals(policy)) report.skipped++;
      else report.errors.add(source.getName() + ": TYPE");
      return false;
    }
    // Renommage direct quand c'est possible, sauf pour faire entrer un « .git » dans un dépôt.
    if (move && !exists
        && !(inRepos(target) && !java.util.Objects.equals(repoOf(source), repoOf(target)) && containsGit(source))
        && source.renameTo(target)) {
      report.done++;
      job.files++;
      return true;
    }
    if (source.isDirectory()) {
      if (!exists && !target.mkdir()) {
        report.errors.add(source.getName() + ": WRITE");
        return false;
      }
      File[] children = source.listFiles();
      if (children == null) {
        report.errors.add(source.getName() + ": UNREADABLE");
        return false;
      }
      boolean all = true;
      for (File child : children) {
        all &= transferOne(child, new File(target, child.getName()), policy, move, job, report);
      }
      if (children.length == 0 && !exists) report.done++;
      if (move && all && !source.delete()) {
        report.errors.add(source.getName() + ": DELETE");
        return false;
      }
      return all;
    }
    if (exists && !REPLACE.equals(policy)) {
      report.skipped++;
      return false;
    }
    try {
      copyFile(source, target, job);
    } catch (IOException e) {
      if (cancelledOrNull(e) != null) throw e;
      report.errors.add(source.getName() + ": " + e.getMessage());
      return false;
    }
    if (move && !source.delete()) {
      report.errors.add(source.getName() + ": DELETE");
      return false;
    }
    report.done++;
    job.files++;
    return true;
  }

  private static void copyFile(File source, File target, Job job) throws IOException {
    File tmp = tempFor(target);
    try {
      try (InputStream in = new FileInputStream(source); OutputStream out = new FileOutputStream(tmp)) {
        byte[] buffer = new byte[1 << 16];
        int n;
        while ((n = in.read(buffer)) > 0) {
          check(job);
          out.write(buffer, 0, n);
          job.bytes += n;
        }
      }
      commit(tmp, target);
      target.setLastModified(source.lastModified());
    } finally {
      if (tmp.exists()) tmp.delete();
    }
  }

  // ─── Supprimer ─────────────────────────────────────────────────────────────

  public Report delete(List<String> paths, Job job) throws IOException {
    // Tout est vérifié avant de supprimer quoi que ce soit.
    List<File> files = new ArrayList<>();
    for (String path : paths) files.add(movable(path));
    Report report = new Report();
    try {
      for (File file : files) {
        int errors = report.errors.size();
        remove(file, job, report);
        if (report.errors.size() == errors) report.done++;
      }
    } catch (Failure e) {
      if (cancelledOrNull(e) == null) throw e;
      report.cancelled = true;
    }
    return report;
  }

  private void remove(File file, Job job, Report report) throws IOException {
    check(job);
    job.current = file.getName();
    boolean link = isLink(file);
    if (!link && file.isDirectory()) {
      File[] children = file.listFiles();
      if (children == null) {
        report.errors.add(file.getName() + ": UNREADABLE");
        return;
      }
      for (File child : children) remove(child, job, report);
    }
    if (!file.delete() && (link || file.exists())) report.errors.add(file.getName() + ": DELETE");
    else job.files++;
  }

  // ─── Texte ─────────────────────────────────────────────────────────────────

  public String readText(String path, int max) throws IOException {
    File file = regular(path);
    if (file.length() > max) throw new Failure("TOO_BIG", file.getName());
    byte[] data = new byte[(int) file.length()];
    try (InputStream in = new FileInputStream(file)) {
      int at = 0;
      while (at < data.length) {
        int n = in.read(data, at, data.length - at);
        if (n < 0) break;
        at += n;
      }
    }
    for (byte b : data) if (b == 0) throw new Failure("BINARY", file.getName());
    String text = utf8(data);
    if (text == null) throw new Failure("BINARY", file.getName());
    return text;
  }

  public void writeText(String path, String text) throws IOException {
    File file = regular(path);
    File tmp = tempFor(file);
    try {
      try (OutputStream out = new FileOutputStream(tmp)) {
        out.write(text.getBytes(StandardCharsets.UTF_8));
      }
      commit(tmp, file);
    } finally {
      if (tmp.exists()) tmp.delete();
    }
  }

  private static String utf8(byte[] data) {
    try {
      return StandardCharsets.UTF_8.newDecoder()
          .onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT)
          .decode(ByteBuffer.wrap(data))
          .toString();
    } catch (CharacterCodingException e) {
      return null;
    }
  }

  // ─── Compresser ────────────────────────────────────────────────────────────

  public Report zip(List<String> sources, String destination, String name, Job job) throws IOException {
    File dest = folder(destination);
    checkName(name, dest);
    List<File> from = new ArrayList<>();
    for (String source : sources) {
      File file = guard(source);
      if (isGit(file)) throw new Failure("GIT", source);
      if (file.equals(repos) || roots.contains(file)) throw new Failure("PROTECTED", source);
      if (!present(file)) throw new Failure("MISSING", source);
      from.add(file);
    }
    File out = new File(dest, name);
    if (present(out)) out = unique(dest, name, false);
    File tmp = tempFor(out);
    Report report = new Report();
    try {
      try (ZipOutputStream zip = new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(tmp)))) {
        for (File file : from) add(zip, file, file.getName(), tmp, job, report);
      }
      commit(tmp, out);
    } catch (Failure e) {
      if (cancelledOrNull(e) == null) throw e;
      report.cancelled = true;
    } finally {
      if (tmp.exists()) tmp.delete();
    }
    return report;
  }

  private void add(ZipOutputStream zip, File file, String entry, File self, Job job, Report report)
      throws IOException {
    check(job);
    job.current = file.getName();
    if (file.equals(self)) return;
    if (isLink(file) || (!file.isFile() && !file.isDirectory())) {
      report.unsafe++;
      return;
    }
    if (inRepos(file) && file.getName().equalsIgnoreCase(".git")) {
      report.git++;
      return;
    }
    if (file.isDirectory()) {
      zip.putNextEntry(new ZipEntry(entry + "/"));
      zip.closeEntry();
      File[] children = file.listFiles();
      if (children == null) {
        report.errors.add(file.getName() + ": UNREADABLE");
        return;
      }
      for (File child : children) add(zip, child, entry + "/" + child.getName(), self, job, report);
      return;
    }
    ZipEntry next = new ZipEntry(entry);
    next.setTime(file.lastModified());
    zip.putNextEntry(next);
    try (InputStream in = new FileInputStream(file)) {
      byte[] buffer = new byte[1 << 16];
      int n;
      while ((n = in.read(buffer)) > 0) {
        check(job);
        zip.write(buffer, 0, n);
        job.bytes += n;
      }
    }
    zip.closeEntry();
    report.done++;
    job.files++;
  }

  // ─── Archives ──────────────────────────────────────────────────────────────

  private interface Visitor {
    void entry(long archive, long entry) throws IOException;
  }

  /** Fichier compressé seul (« journal.log.gz ») : un seul élément, sans nom à l'intérieur. */
  private static boolean isSingle(String name) {
    String n = name.toLowerCase(java.util.Locale.ROOT);
    return (n.endsWith(".gz") || n.endsWith(".bz2") || n.endsWith(".xz") || n.endsWith(".zst")) && !n.contains(".tar.");
  }

  /** Vrai si le fichier compressé ne contient pas une archive (sinon ses noms sont utilisés). */
  private static boolean isRaw(long archive) {
    return (Archive.format(archive) & Archive.FORMAT_BASE_MASK) == Archive.FORMAT_RAW;
  }

  private static String stem(String name) {
    return name.substring(0, name.lastIndexOf('.'));
  }

  /** Volumes d'un RAR découpé (x.part1.rar, x.part2.rar… ou x.rar, x.r00…), dans l'ordre. */
  private static List<File> volumes(File file) throws IOException {
    String name = file.getName();
    File dir = file.getParentFile();
    List<File> parts = new ArrayList<>();
    Matcher m = Pattern.compile("(?i)(.*\\.part)(\\d+)(\\.rar)").matcher(name);
    if (m.matches()) {
      for (int i = 1; i < 1000; i++) {
        String number = String.valueOf(i);
        while (number.length() < m.group(2).length()) number = "0" + number;
        File part = new File(dir, m.group(1) + number + m.group(3));
        if (isLink(part) || !part.isFile()) break;
        parts.add(part);
      }
    } else if (name.toLowerCase(java.util.Locale.ROOT).endsWith(".rar")) {
      parts.add(file);
      for (int i = 0; i < 100; i++) {
        File part = new File(dir, stem(name) + (i < 10 ? ".r0" : ".r") + i);
        if (isLink(part) || !part.isFile()) break;
        parts.add(part);
      }
    }
    if (!parts.contains(file)) {
      parts.clear();
      parts.add(file);
    }
    return parts;
  }

  private static Failure translate(ArchiveException e) {
    String message = String.valueOf(e.getMessage());
    String lower = message.toLowerCase(java.util.Locale.ROOT);
    if (lower.contains("passphrase")) return new Failure("PASSWORD", message);
    if (lower.contains("encrypt")) return new Failure("ENCRYPTED", message);
    if (lower.contains("unrecognized archive")) return new Failure("FORMAT", message);
    return new Failure("ARCHIVE", message);
  }

  private void read(File file, String password, Job job, Visitor visitor) throws IOException {
    List<File> parts = volumes(file);
    long archive = Archive.readNew();
    long entry = 0;
    try {
      Archive.readSupportFilterAll(archive);
      // Pas « toutes » : la détection « mtree » prend un simple texte pour une archive.
      // ZIP en dernier : sa détection se déplace en fin de fichier, ce qui casse un RAR découpé.
      Archive.readSupportFormatCpio(archive);
      Archive.readSupportFormatTar(archive);
      Archive.readSupportFormatGnutar(archive);
      Archive.readSupportFormat7zip(archive);
      Archive.readSupportFormatCab(archive);
      Archive.readSupportFormatRar(archive);
      Archive.readSupportFormatRar5(archive);
      Archive.readSupportFormatIso9660(archive);
      Archive.readSupportFormatZip(archive);
      if (isSingle(file.getName())) Archive.readSupportFormatRaw(archive);
      if (password != null && !password.isEmpty()) {
        Archive.readAddPassphrase(archive, password.getBytes(StandardCharsets.UTF_8));
      }
      byte[][] names = new byte[parts.size()][];
      for (int i = 0; i < names.length; i++) names[i] = parts.get(i).getPath().getBytes(StandardCharsets.UTF_8);
      if (names.length == 1) Archive.readOpenFileName(archive, names[0], 1 << 16);
      else Archive.readOpenFileNames(archive, names, 1 << 16);
      entry = ArchiveEntry.new2(archive);
      for (int count = 0; ; count++) {
        check(job);
        try {
          if (Archive.readNextHeader2(archive, entry) == 0) break;
        } catch (ArchiveException e) {
          // Simple avertissement (nom non convertible, par exemple) : l'entrée est lisible.
          if (e.getCode() != Archive.ERRNO_WARN) throw e;
        }
        if (count >= MAX_ENTRIES) throw new Failure("TOO_MANY", file.getName());
        visitor.entry(archive, entry);
      }
    } catch (ArchiveException e) {
      throw translate(e);
    } finally {
      if (entry != 0) ArchiveEntry.free(entry);
      Archive.free(archive);
    }
  }

  private static String entryName(long entry) {
    String name = ArchiveEntry.pathnameUtf8(entry);
    if (name != null) return name;
    byte[] raw = ArchiveEntry.pathname(entry);
    if (raw == null) return null;
    String decoded = utf8(raw);
    return decoded != null ? decoded : new String(raw, StandardCharsets.ISO_8859_1);
  }

  /** Chemin relatif sans « .. » ni segment vide, ou null s'il est dangereux. */
  static String safe(String name) {
    if (name == null || name.indexOf('\0') >= 0) return null;
    StringBuilder out = new StringBuilder();
    for (String segment : name.replace('\\', '/').split("/")) {
      if (segment.isEmpty() || segment.equals(".")) continue;
      if (segment.equals("..") || segment.getBytes(StandardCharsets.UTF_8).length > 255) return null;
      if (out.length() > 0) out.append('/');
      out.append(segment);
    }
    return out.toString();
  }

  private static int typeOf(long entry) {
    return ArchiveEntry.filetype(entry) & ArchiveEntry.AE_IFMT;
  }

  public List<Item> entries(String path, String password, Job job) throws IOException {
    File file = regular(path);
    boolean single = isSingle(file.getName());
    List<Item> items = new ArrayList<>();
    read(file, password, job, (archive, entry) -> {
      String name = single && isRaw(archive) ? stem(file.getName()) : safe(entryName(entry));
      if (name == null || name.isEmpty()) return;
      boolean dir = typeOf(entry) == ArchiveEntry.AE_IFDIR;
      if (!dir && typeOf(entry) != ArchiveEntry.AE_IFREG) return;
      long size = ArchiveEntry.sizeIsSet(entry) ? ArchiveEntry.size(entry) : 0;
      items.add(new Item(name, dir, size, ArchiveEntry.isDataEncrypted(entry)));
    });
    return items;
  }

  /** Dossiers intermédiaires sous `dest`, ou null si un lien ou un fichier barre la route. */
  private static File parents(File dest, String[] segments) throws IOException {
    File dir = dest;
    for (int i = 0; i < segments.length - 1; i++) {
      dir = new File(dir, segments[i]);
      if (present(dir)) {
        if (isLink(dir) || !dir.isDirectory()) return null;
      } else if (!dir.mkdir()) {
        return null;
      }
    }
    return dir;
  }

  /**
   * Extrait une archive. `base` : dossier de l'archive dont on extrait le contenu (« » pour la
   * racine) ; `include` : noms à prendre dans ce dossier (vide : tout).
   */
  public Report extract(String path, String destination, String base, List<String> include, String policy,
      String password, Job job) throws IOException {
    File file = regular(path);
    File dest = folder(destination);
    boolean repo = inRepos(dest);
    boolean single = isSingle(file.getName());
    String prefix = base == null || base.isEmpty() ? "" : base + "/";
    Set<String> only = include == null || include.isEmpty() ? null : new HashSet<>(include);
    Map<String, String> renamed = new HashMap<>();
    Report report = new Report();
    ByteBuffer buffer = ByteBuffer.allocateDirect(1 << 16);
    byte[] chunk = new byte[1 << 16];
    long[] unchecked = {0};
    try {
      read(file, password, job, (archive, entry) -> {
        String name = single && isRaw(archive) ? stem(file.getName()) : safe(entryName(entry));
        if (name == null) {
          report.unsafe++;
          return;
        }
        if (name.isEmpty() || !name.startsWith(prefix)) return;
        String relative = name.substring(prefix.length());
        if (relative.isEmpty()) return;
        String[] segments = relative.split("/");
        if (only != null && !only.contains(segments[0])) return;
        if (repo) {
          for (String segment : segments) {
            if (segment.equalsIgnoreCase(".git")) {
              report.git++;
              return;
            }
          }
        }
        int type = typeOf(entry);
        boolean isDir = type == ArchiveEntry.AE_IFDIR;
        if ((!isDir && type != ArchiveEntry.AE_IFREG) || ArchiveEntry.hardlinkIsSet(entry)) {
          report.unsafe++;
          return;
        }
        if (KEEP.equals(policy)) {
          String top = renamed.get(segments[0]);
          if (top == null) {
            File there = new File(dest, segments[0]);
            top = present(there) ? unique(dest, segments[0], segments.length > 1 || isDir).getName() : segments[0];
            renamed.put(segments[0], top);
          }
          segments[0] = top;
        }
        File parent = parents(dest, segments);
        if (parent == null) {
          report.errors.add(relative + ": TYPE");
          return;
        }
        File target = new File(parent, segments[segments.length - 1]);
        job.current = target.getName();
        if (isDir) {
          if (!present(target)) {
            if (!target.mkdir()) report.errors.add(relative + ": WRITE");
          } else if (isLink(target) || !target.isDirectory()) {
            report.errors.add(relative + ": TYPE");
          }
          return;
        }
        if (present(target)) {
          if (!REPLACE.equals(policy)) {
            report.skipped++;
            return;
          }
          if (isLink(target) || target.isDirectory()) {
            report.errors.add(relative + ": TYPE");
            return;
          }
        }
        // Seul le ZIP sait déchiffrer : sans cela on écrirait des fichiers illisibles.
        if (ArchiveEntry.isDataEncrypted(entry)) {
          if ((Archive.format(archive) & Archive.FORMAT_BASE_MASK) != Archive.FORMAT_ZIP) {
            throw new Failure("ENCRYPTED", relative);
          }
          if (password == null || password.isEmpty()) throw new Failure("PASSWORD", relative);
        }
        File tmp = tempFor(target);
        try {
          try (OutputStream out = new FileOutputStream(tmp)) {
            while (true) {
              check(job);
              buffer.clear();
              Archive.readData(archive, buffer);
              buffer.flip();
              int n = buffer.remaining();
              if (n == 0) break;
              buffer.get(chunk, 0, n);
              out.write(chunk, 0, n);
              job.bytes += n;
              unchecked[0] += n;
              if (unchecked[0] >= 8 << 20) {
                unchecked[0] = 0;
                if (dest.getUsableSpace() < FREE_MARGIN) throw new Failure("NO_SPACE", "");
              }
            }
          }
          commit(tmp, target);
          if (ArchiveEntry.mtimeIsSet(entry)) target.setLastModified(ArchiveEntry.mtime(entry) * 1000);
          report.done++;
          job.files++;
        } catch (ArchiveException e) {
          // Mot de passe ou archive illisible : inutile de continuer. Sinon, fichier suivant.
          Failure failure = translate(e);
          if (!failure.code.equals("ARCHIVE") || e.getCode() == Archive.ERRNO_FATAL) throw failure;
          report.errors.add(relative + ": " + failure.getMessage());
        } finally {
          if (tmp.exists()) tmp.delete();
        }
      });
    } catch (Failure e) {
      if (cancelledOrNull(e) == null) throw e;
      report.cancelled = true;
    }
    return report;
  }
}
