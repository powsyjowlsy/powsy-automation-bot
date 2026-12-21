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
