// Coffre présent mais défaillant : toute opération échoue.
export const AFTER_FIRST_UNLOCK = 1;
export const isAvailableAsync = async () => true;
const fail = async () => {
  throw new Error("Keystore indisponible");
};
export const getItemAsync = fail;
export const setItemAsync = fail;
export const deleteItemAsync = fail;
