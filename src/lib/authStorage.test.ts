import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStorage } from "./authStorage";

describe("authStorage", () => {
  const store: Record<string, string> = {};

  beforeEach(() => {
    Object.keys(store).forEach((key) => delete store[key]);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: vi.fn((key: string) => store[key] ?? null),
        setItem: vi.fn((key: string, value: string) => {
          store[key] = value;
        }),
        removeItem: vi.fn((key: string) => {
          delete store[key];
        }),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps legacy token access centralized and clears the old key on logout", () => {
    authStorage.setToken("token-123");
    expect(authStorage.getToken()).toBe("token-123");

    authStorage.clearToken();
    expect(authStorage.getToken()).toBeNull();
  });
});
