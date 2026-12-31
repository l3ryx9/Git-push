export const data = new Map();
export const failing = { read: false };
export default {
  getItem: async (k) => {
    if (failing.read) throw new Error("lecture impossible");
    return data.has(k) ? data.get(k) : null;
  },
  setItem: async (k, v) => void data.set(k, v),
  removeItem: async (k) => void data.delete(k),
};
