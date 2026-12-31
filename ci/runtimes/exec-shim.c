/*
 * Petit intercepteur chargé (LD_PRELOAD) par les commandes du terminal. Il règle deux
 * contraintes d'Android sans rien exécuter qui ne soit livré dans l'APK :
 *
 *  1. Un script écrit par l'app ne peut pas être exécuté directement. Quand une commande
 *     lance un script (npm, pip, node_modules/.bin/…), on lance à sa place
 *     l'interpréteur de sa première ligne (#!), qui lit le script.
 *     De même, les programmes Termux cherchent « sh » à un emplacement qui n'existe pas ici.
 *  2. Les programmes livrés ont besoin de LD_LIBRARY_PATH, mais les commandes du système
 *     ne doivent pas charger ces bibliothèques à la place des leurs : on ne pose la
 *     variable que pour les programmes du dossier natif de l'application.
 *
 * Variables lues : GITPUSH_NATIVE (dossier natif), GITPUSH_LIB (bibliothèques).
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define LINE_MAX_SHEBANG 256
#define MAX_WORDS 8

static int (*real_execve)(const char *, char *const[], char *const[]);

__attribute__((constructor)) static void init(void) {
  real_execve = (int (*)(const char *, char *const[], char *const[]))dlsym(RTLD_NEXT, "execve");
}

static const char *env_get(char *const envp[], const char *name) {
  size_t n = strlen(name);
  for (; envp && *envp; envp++)
    if (!strncmp(*envp, name, n) && (*envp)[n] == '=') return *envp + n + 1;
  return NULL;
}

/* Cherche `name` dans PATH ; rend 1 et remplit `out` s'il est exécutable. */
static int find_in_path(const char *name, const char *path, char *out, size_t size) {
  if (strchr(name, '/')) return snprintf(out, size, "%s", name) < (int)size && access(out, X_OK) == 0;
  if (!path) path = "/system/bin";
  while (*path) {
    size_t len = strcspn(path, ":");
    if (len && snprintf(out, size, "%.*s/%s", (int)len, path, name) < (int)size && access(out, X_OK) == 0) return 1;
    path += len;
    if (*path == ':') path++;
  }
  return 0;
}

/* Lance un binaire, avec LD_LIBRARY_PATH seulement s'il fait partie de l'application. */
static int launch(const char *path, char *const argv[], char *const envp[]) {
  const char *native = env_get(envp, "GITPUSH_NATIVE");
  const char *libs = env_get(envp, "GITPUSH_LIB");
  if (!native || !libs) return real_execve(path, argv, envp);

  char resolved[PATH_MAX];
  size_t n = strlen(native);
  int ours = realpath(path, resolved) && !strncmp(resolved, native, n) && resolved[n] == '/';

  size_t count = 0;
  while (envp[count]) count++;
  char *next[count + 2];
  char assignment[strlen(libs) + sizeof("LD_LIBRARY_PATH=")];
  snprintf(assignment, sizeof(assignment), "LD_LIBRARY_PATH=%s", libs);

  size_t j = 0;
  int custom = 0;
  for (size_t i = 0; i < count; i++) {
    if (!strncmp(envp[i], "LD_LIBRARY_PATH=", 16)) {
      if (!strcmp(envp[i] + 16, libs)) continue; /* la nôtre : reposée plus bas si besoin */
      custom = 1;                                /* choisie par l'utilisateur : on la garde */
    }
    next[j++] = envp[i];
  }
  if (ours && !custom) next[j++] = assignment;
  next[j] = NULL;
  return real_execve(path, argv, next);
}

static const char *base_name(const char *p) {
  const char *s = strrchr(p, '/');
  return s ? s + 1 : p;
}

/* Vrai pour les emplacements d'interpréteur qui n'existent pas (ou pas ainsi) sur Android. */
static int is_foreign_bin(const char *p) {
  static const char *const dirs[] = {"/bin/", "/usr/bin/", "/usr/local/bin/", "/data/data/com.termux/files/usr/bin/"};
  for (size_t i = 0; i < sizeof(dirs) / sizeof(*dirs); i++)
    if (!strncmp(p, dirs[i], strlen(dirs[i]))) return 1;
  return 0;
}

static int run(const char *path, char *const argv[], char *const envp[], int depth) {
  if (!real_execve) init();
  /* Programme désigné à un emplacement absent d'Android : on cherche son équivalent. */
  char substitute[PATH_MAX];
  if (is_foreign_bin(path) && access(path, F_OK) != 0) {
    const char *name = base_name(path);
    if (!strcmp(name, "sh") && access("/system/bin/sh", X_OK) == 0) path = "/system/bin/sh";
    else if (find_in_path(name, env_get(envp, "PATH"), substitute, sizeof(substitute))) path = substitute;
  }
  char line[LINE_MAX_SHEBANG + 1];
  ssize_t len = -1;
  /* Sans le droit d'exécution, on laisse le système répondre « Permission denied ». */
  if (depth < 2 && access(path, X_OK) == 0) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd >= 0) {
      len = read(fd, line, LINE_MAX_SHEBANG);
      close(fd);
    }
  }
  if (len < 3 || line[0] != '#' || line[1] != '!') return launch(path, argv, envp);
  line[len] = '\0';
  line[strcspn(line, "\r\n")] = '\0';

  char *interp = line + 2 + strspn(line + 2, " \t");
  char *rest = interp + strcspn(interp, " \t");
  if (*rest) *rest++ = '\0';
  rest += strspn(rest, " \t");
  for (size_t n = strlen(rest); n && (rest[n - 1] == ' ' || rest[n - 1] == '\t'); n--) rest[n - 1] = '\0';

  char *words[MAX_WORDS];
  int count = 0;
  const char *wanted = interp;
  if (!strcmp(base_name(interp), "env") && *rest) {
    /* #!/usr/bin/env [-S] programme [options] */
    char *save = NULL;
    for (char *w = strtok_r(rest, " \t", &save); w && count < MAX_WORDS; w = strtok_r(NULL, " \t", &save))
      if (count || strcmp(w, "-S")) words[count++] = w;
    if (!count) return launch(path, argv, envp);
    wanted = words[0];
  } else if (*rest) {
    words[count++] = interp;
    words[count++] = rest; /* comme le noyau : le reste forme un seul argument */
  }

  char program[PATH_MAX];
  int found = 0;
  if (!strncmp(wanted, "/system/", 8)) found = snprintf(program, sizeof(program), "%s", wanted) < (int)sizeof(program);
  else if (is_foreign_bin(wanted) || !strchr(wanted, '/')) {
    const char *name = base_name(wanted);
    if (!strcmp(name, "sh") && access("/system/bin/sh", X_OK) == 0) found = snprintf(program, sizeof(program), "/system/bin/sh") > 0;
    else found = find_in_path(name, env_get(envp, "PATH"), program, sizeof(program));
  } else found = snprintf(program, sizeof(program), "%s", wanted) < (int)sizeof(program);
  if (!found) return launch(path, argv, envp);

  size_t argc = 0;
  while (argv && argv[argc]) argc++;
  char *next[argc + MAX_WORDS + 3];
  size_t j = 0;
  next[j++] = program;
  for (int i = 1; i < count; i++) next[j++] = words[i];
  next[j++] = (char *)path;
  for (size_t i = 1; i < argc; i++) next[j++] = argv[i];
  next[j] = NULL;
  return run(program, next, envp, depth + 1);
}

int execve(const char *path, char *const argv[], char *const envp[]) { return run(path, argv, envp, 0); }

int execv(const char *path, char *const argv[]) { return run(path, argv, environ, 0); }

int execvpe(const char *file, char *const argv[], char *const envp[]) {
  if (!*file) {
    errno = ENOENT;
    return -1;
  }
  const char *path = strchr(file, '/') ? NULL : getenv("PATH");
  char candidate[PATH_MAX];
  int denied = 0;
  if (!strchr(file, '/') && !path) path = "/system/bin";
  do {
    if (path) {
      size_t len = strcspn(path, ":");
      int n = len ? snprintf(candidate, sizeof(candidate), "%.*s/%s", (int)len, path, file)
                  : snprintf(candidate, sizeof(candidate), "%s", file);
      path += len;
      if (*path == ':') path++;
      if (n >= (int)sizeof(candidate)) continue;
    } else if (snprintf(candidate, sizeof(candidate), "%s", file) >= (int)sizeof(candidate)) {
      errno = ENAMETOOLONG;
      return -1;
    }
    run(candidate, argv, envp, 0);
    if (errno == ENOEXEC) { /* script sans « #! » : le shell, comme le fait execvp */
      size_t argc = 0;
      while (argv[argc]) argc++;
      char *next[argc + 3];
      size_t j = 0;
      next[j++] = (char *)"/system/bin/sh";
      next[j++] = candidate;
      for (size_t i = 1; i < argc; i++) next[j++] = argv[i];
      next[j] = NULL;
      return run("/system/bin/sh", next, envp, 0);
    }
    if (errno == EACCES) denied = 1;
    else if (errno != ENOENT && errno != ENOTDIR) return -1;
  } while (path && *path);
  if (denied) errno = EACCES;
  return -1;
}

int execvp(const char *file, char *const argv[]) { return execvpe(file, argv, environ); }
