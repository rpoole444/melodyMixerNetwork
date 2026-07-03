const DEFAULT_NAMESPACE = "human-frequency";
const CURRENT_VERSION = 1;

type StoredValue<T> = {
  version: number;
  value: T;
};

const isBrowser = () => typeof window !== "undefined" && typeof window.localStorage !== "undefined";

const storageKey = (key: string, namespace = DEFAULT_NAMESPACE) => `${namespace}:${key}`;

export const safeStorage = {
  isAvailable() {
    if (!isBrowser()) return false;

    try {
      const testKey = storageKey("__test__");
      window.localStorage.setItem(testKey, "1");
      window.localStorage.removeItem(testKey);
      return true;
    } catch {
      return false;
    }
  },

  get<T>(key: string, fallback: T, namespace = DEFAULT_NAMESPACE): T {
    if (!this.isAvailable()) return fallback;

    try {
      const raw = window.localStorage.getItem(storageKey(key, namespace));
      if (!raw) return fallback;
      const parsed = JSON.parse(raw) as StoredValue<T> | T;
      if (parsed && typeof parsed === "object" && "version" in parsed && "value" in parsed) {
        return (parsed as StoredValue<T>).value ?? fallback;
      }
      return parsed as T;
    } catch {
      this.remove(key, namespace);
      return fallback;
    }
  },

  set<T>(key: string, value: T, namespace = DEFAULT_NAMESPACE) {
    if (!this.isAvailable()) return;

    try {
      window.localStorage.setItem(storageKey(key, namespace), JSON.stringify({ version: CURRENT_VERSION, value }));
    } catch {
      // Ignore quota/private-mode failures. UI state is helpful, not required.
    }
  },

  remove(key: string, namespace = DEFAULT_NAMESPACE) {
    if (!isBrowser()) return;
    window.localStorage.removeItem(storageKey(key, namespace));
  },

  clearNamespace(namespace = DEFAULT_NAMESPACE) {
    if (!isBrowser()) return;
    const prefix = `${namespace}:`;
    Array.from({ length: window.localStorage.length }, (_, index) => window.localStorage.key(index))
      .filter((key): key is string => Boolean(key))
      .filter((key) => key.startsWith(prefix))
      .forEach((key) => window.localStorage.removeItem(key));
  },
};
