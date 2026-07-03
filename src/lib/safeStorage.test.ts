import { describe, expect, it, beforeEach, vi } from "vitest";
import { safeStorage } from "./safeStorage";

describe("safeStorage", () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
        clear: () => store.clear(),
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        get length() {
          return store.size;
        },
      },
    });
  });

  it("stores values under the Human Frequency namespace", () => {
    safeStorage.set("library:filters", { search: "jazz" });

    expect(store.get("human-frequency:library:filters")).toContain("jazz");
    expect(safeStorage.get("library:filters", { search: "" })).toEqual({ search: "jazz" });
  });

  it("falls back and clears corrupted values", () => {
    store.set("human-frequency:bad", "{nope");

    expect(safeStorage.get("bad", "fallback")).toBe("fallback");
    expect(store.get("human-frequency:bad")).toBeUndefined();
  });

  it("clears only the selected namespace", () => {
    safeStorage.set("one", 1);
    safeStorage.set("two", 2, "other");

    safeStorage.clearNamespace();

    expect(safeStorage.get("one", null)).toBeNull();
    expect(safeStorage.get("two", null, "other")).toBe(2);
  });
});
