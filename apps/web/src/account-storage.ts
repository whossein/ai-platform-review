export type AccountStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// Bind each view (including its pending async work) to the authenticated account.
// Legacy unscoped entries have no verified owner and must not be auto-imported.
export function accountStorage(userId?: string, backend?: AccountStorage): AccountStorage {
  const prefix = "ai-review:" + encodeURIComponent(userId ?? "") + ":";
  return {
    getItem(key) {
      return userId ? (backend ?? localStorage).getItem(prefix + key) : null;
    },
    setItem(key, value) {
      if (userId) (backend ?? localStorage).setItem(prefix + key, value);
    },
    removeItem(key) {
      if (userId) (backend ?? localStorage).removeItem(prefix + key);
    },
  };
}
