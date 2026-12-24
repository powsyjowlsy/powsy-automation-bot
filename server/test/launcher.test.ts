import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_FAILED, EXIT_PORT_TAKEN, PortTakenError, READY_PREFIX, exitCodeFor, exitIfStuck, explainListenError, ignoreLostOutput, isLauncherMode, onInputEnd, readyLine } from "../src/proc/launcher.js";

const listenFailure = (code: string, syscall = "listen"): Error => Object.assign(new Error(`${syscall} ${code}: made up for a test`), { code, syscall });

describe("isLauncherMode", () => {
  it.each([
    [["--launcher"], true],
    [["--other", "--launcher"], true],
    [[], false],
    [["launcher"], false],
    [["--launcher=1"], false],
  ])("%j gives %s", (args, expected) => {
    expect(isLauncherMode(args)).toBe(expected);
  });
});

describe("readyLine", () => {
  it("is one line with the address of the page", () => {
    expect(readyLine("127.0.0.1", 4318)).toBe("POWSY_READY http://127.0.0.1:4318");
    expect(READY_PREFIX).toBe("POWSY_READY");
  });
});

describe("onInputEnd", () => {
  it("stops when the input ends, and ignores what arrived on it", async () => {
    const input = new PassThrough();
    const stop = vi.fn();
    onInputEnd(input, stop);

    input.write("quit\nstop\n");
    await new Promise(setImmediate);
    expect(stop).not.toHaveBeenCalled();

    input.end();
    await vi.waitFor(() => {
      expect(stop).toHaveBeenCalled();
    });
    await new Promise(setImmediate); // "close" follows "end".
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("stops when the input closes without an end", async () => {
    const input = new PassThrough();
    const stop = vi.fn();
    onInputEnd(input, stop);
    input.destroy();
    await new Promise(setImmediate);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("stops once when the input breaks, also when it breaks twice", () => {
    const input = Object.assign(new EventEmitter(), { resume: vi.fn() });
    const stop = vi.fn();
    onInputEnd(input, stop);
    expect(input.resume).toHaveBeenCalled();
    input.emit("error", listenFailure("EPIPE", "read"));
    input.emit("error", listenFailure("EPIPE", "read"));
    input.emit("close");
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("ignoreLostOutput", () => {
  it("outlives every failed write, not only the first", () => {
    const output = new EventEmitter();
    ignoreLostOutput([output]);
    expect(output.emit("error", listenFailure("EPIPE", "write"))).toBe(true);
    expect(output.emit("error", listenFailure("EPIPE", "write"))).toBe(true);
  });
});

describe("explainListenError", () => {
  it.each(["EADDRINUSE", "EACCES"])("says in one line that the port is taken on %s", (code) => {
    const explained = explainListenError(listenFailure(code), 4318);
    expect(explained).toBeInstanceOf(PortTakenError);
    expect((explained as Error).message).toMatch(/^[^\n]*4318[^\n]*$/);
    expect(exitCodeFor(explained)).toBe(EXIT_PORT_TAKEN);
  });

  it.each([listenFailure("EADDRNOTAVAIL"), new Error("other"), "text"])("leaves another problem as it is: %s", (err) => {
    expect(explainListenError(err, 4318)).toBe(err);
  });
});

describe("exitCodeFor", () => {
  it("is 3 only for a taken port, and not for a folder that can't be opened", () => {
    expect(EXIT_PORT_TAKEN).toBe(3);
    expect(EXIT_FAILED).toBe(1);
    expect(exitCodeFor(listenFailure("EACCES", "mkdir"))).toBe(EXIT_FAILED);
    expect(exitCodeFor(new Error("other"))).toBe(EXIT_FAILED);
  });
});

describe("exitIfStuck", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends the app after 45 seconds, not before", () => {
    const exit = vi.fn();
    exitIfStuck(exit);
    vi.advanceTimersByTime(44_999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("does not keep the app open by itself", () => {
    expect(exitIfStuck(vi.fn()).hasRef()).toBe(false);
  });
});
