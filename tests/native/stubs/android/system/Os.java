package android.system;

/** Remplace la classe Android pour les tests sur ordinateur (utilisée par la bibliothèque libarchive). */
public final class Os {
  public static String getenv(String name) {
    return System.getenv(name);
  }

  public static void setenv(String name, String value, boolean overwrite) throws ErrnoException {}
}
