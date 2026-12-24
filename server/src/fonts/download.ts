import { createHash } from "node:crypto";
import { RequestError } from "../requestError.js";
import type { FontEntry } from "./catalog.js";

/*
 * The only place where the server itself goes online. It fetches one font from the public
 * Google Fonts repository, at one fixed version. The address is built from the app's own
 * list, and nothing about the user or their videos is sent.
 */

const FONTS_VERSION = "ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9";
const TIME_LIMIT_MS = 2 * 60_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface DownloadOptions {
  readonly fetch: Fetch;
  readonly signal: AbortSignal;
  readonly timeLimitMs?: number;
}

export function fontUrl(entry: FontEntry & { readonly folder: string }): string {
  return `https://raw.githubusercontent.com/google/fonts/${FONTS_VERSION}/ofl/${entry.folder}/${entry.file}`;
}

/** The font file, checked. Nothing is saved here. */
export async function downloadFont(entry: FontEntry & { readonly folder: string }, { fetch, signal, timeLimitMs = TIME_LIMIT_MS }: DownloadOptions): Promise<Buffer> {
  const { name, bytes } = entry;
  const wrongFile = (): RequestError => new RequestError(502, `The file that arrived is not the ${name} font this app expects, so it was thrown away.`);
  const tooLate = AbortSignal.timeout(timeLimitMs);
  // Also ends the transfer when it is given up half-way.
  const giveUp = new AbortController();
  try {
    const response = await fetch(fontUrl(entry), {
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.any([signal, tooLate, giveUp.signal]),
    });
    if (response.status !== 200) throw new RequestError(502, `${name} could not be downloaded: the font site answered with error ${response.status}.`);
    const parts: Uint8Array[] = [];
    let received = 0;
    if (response.body !== null) {
      for await (const part of response.body as AsyncIterable<Uint8Array>) {
        received += part.length;
        if (received > bytes) throw wrongFile();
        parts.push(part);
      }
    }
    const data = Buffer.concat(parts);
    if (data.length !== bytes || createHash("sha256").update(data).digest("hex") !== entry.sha256) throw wrongFile();
    return data;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    if (signal.aborted) throw new RequestError(503, "The download was stopped because the app is closing.", { cause: error });
    if (tooLate.aborted) throw new RequestError(504, `${name} took too long to download. Check your internet connection, then try again.`, { cause: error });
    throw new RequestError(502, `${name} could not be downloaded. Check your internet connection, then try again.`, { cause: error });
  } finally {
    giveUp.abort();
  }
}
