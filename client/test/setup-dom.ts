import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

/*
 * jsdom has <dialog> but not showModal() or close(). This stand-in sets the open
 * attribute and fires the events the app listens for; it is not a full modal
 * (no top layer, no inert background).
 */
const proto = window.HTMLDialogElement.prototype as HTMLDialogElement & { __powsyPolyfill?: boolean };
if (typeof proto.showModal !== "function") {
  proto.showModal = function showModal(this: HTMLDialogElement): void {
    this.setAttribute("open", "");
  };
  proto.close = function close(this: HTMLDialogElement): void {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
}

afterEach(() => {
  cleanup();
});

/* React Flow measures nodes; jsdom has no layout, so give it fixed sizes. */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof window.ResizeObserver === "undefined") {
  window.ResizeObserver = ResizeObserverStub;
}
if (typeof window.DOMMatrixReadOnly === "undefined") {
  class DOMMatrixReadOnlyStub {
    m22: number;
    constructor(transform?: string) {
      const scale = transform?.match(/scale\(([1-9.])\)/)?.[1];
      this.m22 = scale !== undefined ? Number(scale) : 1;
    }
  }
  window.DOMMatrixReadOnly = DOMMatrixReadOnlyStub as unknown as typeof DOMMatrixReadOnly;
}
Object.defineProperties(window.HTMLElement.prototype, {
  offsetHeight: { get(this: HTMLElement) { return Number.parseFloat(this.style.height) || 1; }, configurable: true },
  offsetWidth: { get(this: HTMLElement) { return Number.parseFloat(this.style.width) || 1; }, configurable: true },
});
