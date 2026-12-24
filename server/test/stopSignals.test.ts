import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { onStopRequest } from "../src/proc/stopSignals.js";

describe("onStopRequest", () => {
  it.each(["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"])("closes the app properly on %s", (signal) => {
    const source = new EventEmitter();
    const seen: string[] = [];
    onStopRequest(source, (name) => seen.push(name));

    source.emit(signal);

    expect(seen).toEqual([signal]);
  });

  it("leaves a second Ctrl+C to the system, so a stuck app can still be stopped", () => {
    const source = new EventEmitter();
    onStopRequest(source, () => undefined);

    source.emit("SIGINT");

    expect(source.listenerCount("SIGINT")).toBe(0);
  });
});
