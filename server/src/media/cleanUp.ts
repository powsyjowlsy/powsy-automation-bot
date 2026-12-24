import { rm } from "node:fs/promises";

/**
 * Deletes a temporary file or folder. Another program, such as a virus scanner, can hold
 * it for a moment, so it is tried a few times. A failure is only reported: it must not
 * replace the result, or the error, of the work the file was for.
 */
export async function cleanUp(target: string): Promise<void> {
  try {
    await rm(target, { recursive: true, force: true, maxRetries: 8 });
  } catch (error) {
    console.warn("A temporary file could not be deleted:", error);
  }
}
