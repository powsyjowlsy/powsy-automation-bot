import { stat } from "node:fs/promises";
import path from "node:path";

/* The watermark goes to FFmpeg as an input, so only a plain file on this computer is allowed. */

const URL_SCHEME = /^[a-z][a-z0-9+.-]+:/i; // two letters or more, so a drive letter is not one
const NETWORK_PATH = /^[\\/]{2}/;

/** Why the image can't be used, or null when it can. */
export async function watermarkProblem(file: string): Promise<string | null> {
  if (URL_SCHEME.test(file) || NETWORK_PATH.test(file) || !path.isAbsolute(file)) {
    return "The watermark must be a file on this computer. Fix it in Video Editor settings.";
  }
  const isFile = await stat(file).then(
    (info) => info.isFile(),
    () => false,
  );
  return isFile ? null : `The watermark image was not found: ${file}. Fix it in Video Editor settings.`;
}
