/*
 * What the app needs when a small program starts it without a window. That program holds
 * the other end of the app's input and output, and shows its icon by the clock.
 * It asks the app to stop by closing the input, which also happens when it is killed.
 */

/** A program argument and not a variable, because the programs the app starts get its variables. */
const LAUNCHER_ARG = "--launcher";
/** Starts the line that tells the launcher that the page can be opened. The address follows. */
export const READY_PREFIX = "POWSY_READY";
export const EXIT_FAILED = 1;
/** Lets the launcher try another port. */
export const EXIT_PORT_TAKEN = 3;
/** Closing waits for the running step and for sign-in windows. That takes seconds, never this long. */
const STUCK_AFTER_MS = 45_000;

/** `args` without the program and the script. */
export function isLauncherMode(args: readonly string[]): boolean {
  return args.includes(LAUNCHER_ARG);
}

export function readyLine(host: string, port: number): string {
  return `${READY_PREFIX} http://${host}:${port}`;
}

export interface InputSource {
  on(event: "end" | "close" | "error", listener: () => void): unknown;
  resume(): unknown;
}

/** Calls `stop` once, when the input ends in any way. What arrives on it is thrown away. */
export function onInputEnd(input: InputSource, stop: () => void): void {
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    stop();
  };
  for (const event of ["end", "close", "error"] as const) input.on(event, end);
  input.resume(); // Without this the end is never noticed.
}

export interface OutputTarget {
  on(event: "error", listener: () => void): unknown;
}

/**
 * When the launcher is gone, writing to it fails, and Node ends a program that doesn't
 * handle that. The app must get to its cleanup, so a line that nobody reads is given up.
 */
export function ignoreLostOutput(outputs: readonly OutputTarget[]): void {
  for (const output of outputs) output.on("error", () => undefined);
}

/** Calls `exit` when closing hangs. Nobody would see that the app still runs. */
export function exitIfStuck(exit: () => void): NodeJS.Timeout {
  return setTimeout(exit, STUCK_AFTER_MS).unref();
}

export class PortTakenError extends Error {
  constructor(port: number, cause: unknown) {
    super(`Powsy can't use port ${port}. Another program is using it, or Windows keeps it for itself.`, { cause });
    this.name = "PortTakenError";
  }
}

/** Only for what listening threw: opening a folder can fail with EACCES too. Windows gives that code for a port it reserved. */
export function explainListenError(err: unknown, port: number): unknown {
  const code = err instanceof Error && "code" in err ? err.code : undefined;
  return code === "EADDRINUSE" || code === "EACCES" ? new PortTakenError(port, err) : err;
}

export function exitCodeFor(err: unknown): number {
  return err instanceof PortTakenError ? EXIT_PORT_TAKEN : EXIT_FAILED;
}
