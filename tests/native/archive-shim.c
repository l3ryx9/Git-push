/* libarchive-android ajoute deux fonctions à la libarchive qu'elle embarque ; la libarchive de
 * l'ordinateur ne les a pas. Version minimale pour les tests (une seule tâche à la fois). */
#include <stddef.h>
#include <stdlib.h>

struct archive;

static struct {
  struct archive *archive;
  void *data;
} slots[64];

void archive_set_user_data(struct archive *archive, void *data) {
  for (int i = 0; i < 64; i++) {
    if (slots[i].archive == archive || !slots[i].archive) {
      slots[i].archive = archive;
      slots[i].data = data;
      return;
    }
  }
  abort();
}

void *archive_get_user_data(struct archive *archive) {
  for (int i = 0; i < 64; i++) {
    if (slots[i].archive == archive) return slots[i].data;
  }
  return NULL;
}

/* Fonction plus récente de libarchive. */
struct archive_entry;
const char *archive_entry_hardlink(struct archive_entry *entry);

int archive_entry_hardlink_is_set(struct archive_entry *entry) {
  return archive_entry_hardlink(entry) != NULL;
}
