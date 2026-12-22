import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefersReducedMotion, useReducedMotion } from "../src/lib/reducedMotion";

function Probe(): ReactElement {
  return <p>{useReducedMotion() ? "reduced" : "full"}</p>;
}

function stubMatchMedia(): { readonly set: (matches: boolean) => void; readonly listeners: Set<() => void>; readonly queries: string[] } {
  let matches = false;
  const listeners = new Set<() => void>();
  const queries: string[] = [];
  vi.stubGlobal("matchMedia", (query: string) => {
    queries.push(query);
    return {
      get matches(): boolean {
        return matches;
      },
      addEventListener: (type: string, listener: () => void) => {
        if (type === "change") listeners.add(listener);
      },
      removeEventListener: (type: string, listener: () => void) => {
        if (type === "change") listeners.delete(listener);
      },
    };
  });
  return {
    set: (next) => {
      matches = next;
      for (const listener of listeners) listener();
    },
    listeners,
    queries,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useReducedMotion", () => {
  it("is false when matchMedia is missing", () => {
    vi.stubGlobal("matchMedia", undefined);
    render(<Probe />);
    expect(screen.getByText("full")).toBeDefined();
    expect(prefersReducedMotion()).toBe(false);
  });

  it("follows the system setting and stops listening on unmount", () => {
    const media = stubMatchMedia();
    const view = render(<Probe />);
    expect(screen.getByText("full")).toBeDefined();
    expect(media.queries).toContain("(prefers-reduced-motion: reduce)");
    expect(media.listeners.size).toBe(1);

    act(() => {
      media.set(true);
    });
    expect(screen.getByText("reduced")).toBeDefined();
    expect(prefersReducedMotion()).toBe(true);

    view.unmount();
    expect(media.listeners.size).toBe(0);
  });
});
