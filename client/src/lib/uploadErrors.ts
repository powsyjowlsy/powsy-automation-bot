export const INTERRUPTED_MESSAGE =
  "The upload was refused or interrupted. Check that the file is a supported video under the size limit, then try again.";

/** ".mp4" for "Clip.MP4"; "" when there is no extension. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot).toLowerCase();
}

/** Same wording as the server's 415, so a refusal reads the same either way. */
export function checkExtension(name: string, accepted: readonly string[]): string | null {
  if (accepted.includes(extensionOf(name))) return null;
  return `Only ${accepted.join(", ")} files are accepted. Change this in Loader settings.`;
}

const FALLBACK: Readonly<Record<number, string>> = {
  409: "This video is already loaded.",
  413: "The file is too large.",
  415: "This file is not in a format the Loader accepts.",
};

/**
 * Text for a failed upload. Status 0 means the browser saw no answer, which happens
 * when the server refuses a large or wrong file and closes the connection early.
 */
export function describeUploadFailure(status: number, serverMessage: string | null): string {
  if (status === 0) return INTERRUPTED_MESSAGE;
  if (serverMessage !== null && serverMessage.length > 0) return serverMessage;
  return FALLBACK[status] ?? `The server answered ${String(status)}.`;
}
