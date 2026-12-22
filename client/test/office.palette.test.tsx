import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { darken, isTransparent, lighten, readPalette, usePalette, withAlpha } from "../src/office/palette";

const root = document.documentElement;
let sheet: HTMLStyleElement;

beforeEach(() => {
  sheet = document.createElement("style");
  sheet.textContent = `
    :root { --office-floor: #E9E4DA; --office-floor-alt: #DED7CA; --office-wall-side: #B5C1D1; --office-glow: transparent; --ok: #1d7a46; --bot-loader: #EAB308; }
    [data-theme="dark"] { --office-floor: #1B1F2E; --office-glow: #A78BFA; }
  `;
  document.head.append(sheet);
});

afterEach(() => {
  sheet.remove();
  root.removeAttribute("data-theme");
  root.removeAttribute("lang");
});

describe("readPalette", () => {
  it("reads the theme's variables into a frozen object", () => {
    const palette = readPalette();
    expect(palette).toMatchObject({ floor: "#E9E4DA", floorAlt: "#DED7CA", wallSide: "#B5C1D1", glow: "transparent", ok: "#1d7a46" });
    expect(palette.bots.loader).toBe("#EAB308");
    expect(Object.isFrozen(palette)).toBe(true);
    expect(Object.isFrozen(palette.bots)).toBe(true);
    expect(palette.wood).toBe("transparent");
  });
});

describe("usePalette", () => {
  it("keeps one object until the theme changes", async () => {
    const hook = renderHook(() => usePalette());
    const light = hook.result.current;
    hook.rerender();
    expect(hook.result.current).toBe(light);

    await act(async () => {
      root.setAttribute("lang", "en");
      await Promise.resolve();
    });
    expect(hook.result.current).toBe(light);

    await act(async () => {
      root.setAttribute("data-theme", "dark");
      await Promise.resolve();
    });
    expect(hook.result.current).not.toBe(light);
    expect(hook.result.current.floor).toBe("#1B1F2E");
    expect(hook.result.current.glow).toBe("#A78BFA");
    hook.unmount();
  });
});

describe("colour helpers", () => {
  it("shades hex colours, long or short", () => {
    expect(lighten("#000000", 0.2)).toBe("#333333");
    expect(darken("#ffffff", 0.2)).toBe("#cccccc");
    expect(darken("#fff", 0.2)).toBe("#cccccc");
    expect(withAlpha("#EAB308", 0.14)).toBe("rgba(234, 179, 8, 0.14)");
  });

  it("leaves other colours alone", () => {
    for (const colour of ["transparent", "rgba(0, 0, 0, 0.18)", "#12345"]) {
      expect(lighten(colour, 0.2)).toBe(colour);
      expect(darken(colour, 0.2)).toBe(colour);
      expect(withAlpha(colour, 0.5)).toBe(colour);
    }
  });

  it("knows a clear colour however it is written", () => {
    expect(["transparent", "", "#0000", "#00000000", "rgba(0, 0, 0, 0)"].every(isTransparent)).toBe(true);
    expect(["#A78BFA", "#000", "rgba(0, 0, 0, 0.5)"].some(isTransparent)).toBe(false);
  });
});
