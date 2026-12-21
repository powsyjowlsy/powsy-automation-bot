import type { ClientRequest, IncomingMessage } from "node:http";

/** The Vite dev server's own origins. Only these are rewritten. */
export function devOrigins(devPort: number): ReadonlySet<string> {
  return new Set([`http://127.0.0.1:${String(devPort)}`, `http://localhost:${String(devPort)}`]);
}

/**
 * The API guard only accepts writes whose Origin is the API's own address. In dev the
 * page is served from the Vite port, so the proxy swaps that one Origin for the API's.
 * Any other Origin is left as sent, so the guard still refuses other sites.
 */
export function rewriteOrigin(origin: string | undefined, devPort: number, apiOrigin: string): string | null {
  if (origin === undefined) return null;
  return devOrigins(devPort).has(origin.toLowerCase()) ? apiOrigin : null;
}

export function originRewriter(devPort: number, apiOrigin: string) {
  return (proxyReq: ClientRequest, req: IncomingMessage): void => {
    const next = rewriteOrigin(req.headers.origin, devPort, apiOrigin);
    if (next !== null) proxyReq.setHeader("origin", next);
  };
}
