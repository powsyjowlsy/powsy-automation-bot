import { afterEach, describe, expect, it, vi } from "vitest";
import { browserStorage, loadView, saveView, VIEW_KEY } from "../src/lib/viewPref";

function stored(value: string | null): Pick<Storage, "getItem"> {
  return { getItem: (key) => (key === VIEW_KEY ? value : null) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadView", () => {
  it("opens on the office unless canvas was saved", () => {
    expect(loadView(stored(null))).toBe("office");
    expect(loadView(stored("canvas"))).toBe("canvas");
    expect(loadView(stored("office"))).toBe("office");
    expect(loadView(stored("Canvas "))).toBe("office");
    expect(loadView(null)).toBe("office");
  });

  it("opens on the office when storage throws", () => {
    const storage = {
      getItem: (): string => {
        throw new Error("blocked");
      },
    };
    expect(loadView(storage)).toBe("office");
  });
});

describe("saveView", () => {
  it("writes the choice under the view key", () => {
    const setItem = vi.fn();
    saveView({ setItem }, "canvas");
    expect(setItem).toHaveBeenCalledWith("powsy.view", "canvas");
  });

  it("does not throw when storage is missing or refuses", () => {
    const storage = {
      setItem: (): void => {
        throw new Error("full");
      },
    };
    expect(() => {
      saveView(storage, "canvas");
    }).not.toThrow();
    expect(() => {
      saveView(null, "office");
    }).not.toThrow();
  });
});

describe("browserStorage", () => {
  it("is null without a window", () => {
    expect(browserStorage()).toBeNull();
  });

  it("is null when reading localStorage throws", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("denied");
      },
    });
    expect(browserStorage()).toBeNull();
  });

  it("returns localStorage when it can be read", () => {
    const localStorage = { getItem: () => null };
    vi.stubGlobal("window", { localStorage });
    expect(browserStorage()).toBe(localStorage);
  });
});
