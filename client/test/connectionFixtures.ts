import type { Connection, ConnectionsReport, Hold } from "@powsy/shared";

export function makeConnection(over: Partial<Connection> = {}): Connection {
  return { engine: "claude-cli", state: "connected", detail: "Signed in with your Claude plan.", fix: null, signInEndsAt: null, quota: null, ...over };
}

export function makeReport(claude: Partial<Connection> = {}, gemini: Partial<Connection> = {}, hold: Hold | null = null): ConnectionsReport {
  return {
    connections: [makeConnection(claude), makeConnection({ engine: "antigravity-cli", detail: "Signed in with your Google AI plan.", ...gemini })],
    hold,
    appVersion: "0.0.1",
  };
}

export const ENGINE_REPORT = {
  ready: true,
  transcription: true,
  engines: { "claude-cli": true, "antigravity-cli": true },
  checks: [],
  checkedAt: "2026-12-24T01:00:00.000Z",
};

export interface FakeServer {
  report: ConnectionsReport;
  /** Every request as "METHOD url". */
  readonly calls: string[];
  /** Answers of the next requests to a URL, in order. They win over `report`. */
  readonly answers: Map<string, (() => Response | Promise<Response>)[]>;
  readonly posts: () => string[];
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

export function jsonAnswer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function fakeServer(report: ConnectionsReport): FakeServer {
  const calls: string[] = [];
  const answers = new Map<string, (() => Response | Promise<Response>)[]>();
  const server: FakeServer = {
    report,
    calls,
    answers,
    posts: () => calls.filter((c) => c.startsWith("POST ")).map((c) => c.slice(5)),
    fetch: async (url, init) => {
      if (url === "/api/session") return jsonAnswer(200, { app: "Powsy Automation Bot", token: "t" });
      calls.push(`${init?.method ?? "GET"} ${url}`);
      const special = answers.get(url)?.shift();
      if (special !== undefined) return special();
      if (url.startsWith("/api/engines")) return jsonAnswer(200, ENGINE_REPORT);
      if (url.startsWith("/api/connections") || url === "/api/hold/release") return jsonAnswer(200, server.report);
      if (url === "/api/batches") return jsonAnswer(200, { batches: [] });
      if (url === "/api/videos") return jsonAnswer(200, { videos: [] });
      return jsonAnswer(404, { error: "Not in this test." });
    },
  };
  return server;
}
