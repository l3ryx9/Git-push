/* Prototypes des fonctions ci-dessous : sans eux, le compilateur croit qu'elles renvoient un
 * entier et tronque les pointeurs. */
struct archive;
struct archive_entry;

void archive_set_user_data(struct archive *archive, void *data);
void *archive_get_user_data(struct archive *archive);
int archive_entry_hardlink_is_set(struct archive_entry *entry);
