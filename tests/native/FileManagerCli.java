import expo.modules.gitcrushnative.FileManager;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Accès en ligne de commande à FileManager (le code de l'APK), pour tests/filemanager-native.test.mjs. */
public class FileManagerCli {
  public static void main(String[] args) throws Exception {
    List<File> roots = new ArrayList<>();
    for (String root : args[1].split(",")) roots.add(new File(root));
    FileManager files = new FileManager(new File(args[0]), roots);
    FileManager.Job job = new FileManager.Job();
    String op = args[2];
    String[] a = Arrays.copyOfRange(args, 3, args.length);
    try {
      switch (op) {
        case "list": {
          List<String> out = new ArrayList<>();
          for (FileManager.Node n : files.list(a[0])) {
            out.add("{\"name\":" + json(n.name) + ",\"dir\":" + n.dir + ",\"link\":" + n.link + ",\"size\":" + n.size + "}");
          }
          System.out.println("[" + String.join(",", out) + "]");
          break;
        }
        case "copy":
        case "move":
          print(files.transfer(rest(a, 2), a[0], a[1], op.equals("move"), job));
          break;
        case "delete":
          print(files.delete(Arrays.asList(a), job));
          break;
        case "rename":
          files.rename(a[0], a[1]);
          System.out.println("{}");
          break;
        case "mkdir":
          files.createFolder(a[0], a[1]);
          System.out.println("{}");
          break;
        case "touch":
          files.createFile(a[0], a[1]);
          System.out.println("{}");
          break;
        case "read":
          System.out.println("{\"text\":" + json(files.readText(a[0], 1 << 20)) + "}");
          break;
        case "write":
          files.writeText(a[0], a[1]);
          System.out.println("{}");
          break;
        case "zip":
          print(files.zip(rest(a, 2), a[0], a[1], job));
          break;
        case "entries": {
          List<String> out = new ArrayList<>();
          for (FileManager.Item i : files.entries(a[0], a[1].equals("-") ? null : a[1], job)) {
            out.add("{\"path\":" + json(i.path) + ",\"dir\":" + i.dir + ",\"size\":" + i.size + ",\"encrypted\":" + i.encrypted + "}");
          }
          System.out.println("[" + String.join(",", out) + "]");
          break;
        }
        case "extract":
          // archive destination base règle mot-de-passe [noms…]
          print(files.extract(a[0], a[1], a[2], rest(a, 5), a[3], a[4].equals("-") ? null : a[4], job));
          break;
        case "cancelled-copy":
          job.cancelled = true;
          print(files.transfer(rest(a, 1), a[0], "skip", false, job));
          break;
        default:
          throw new IllegalArgumentException(op);
      }
    } catch (FileManager.Failure e) {
      System.out.println("{\"fail\":" + json(e.code) + ",\"message\":" + json(String.valueOf(e.getMessage())) + "}");
    }
  }

  private static List<String> rest(String[] a, int from) {
    return Arrays.asList(Arrays.copyOfRange(a, from, a.length));
  }

  private static void print(FileManager.Report r) {
    List<String> errors = new ArrayList<>();
    for (String e : r.errors) errors.add(json(e));
    System.out.println("{\"done\":" + r.done + ",\"skipped\":" + r.skipped + ",\"git\":" + r.git + ",\"unsafe\":" + r.unsafe
        + ",\"cancelled\":" + r.cancelled + ",\"errors\":[" + String.join(",", errors) + "]}");
  }

  private static String json(String s) {
    StringBuilder out = new StringBuilder("\"");
    for (char c : s.toCharArray()) {
      if (c == '"' || c == '\\') out.append('\\').append(c);
      else if (c < 32) out.append(String.format("\\u%04x", (int) c));
      else out.append(c);
    }
    return out.append('"').toString();
  }
}
