import { describe, expect, it } from "vitest";
import { createCheckRunner, runStartupChecks, type CheckDeps } from "../src/checks/startup.js";
import type { RunOptions, RunResult } from "../src/proc/run.js";

function result(partial: Partial<RunResult>): RunResult {
  return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false, aborted: false, truncated: false, ...partial };
}

function deps(overrides: {
  env?: NodeJS.ProcessEnv;
  found?: Record<string, string | null>;
  auth?: RunResult | Error;
}): CheckDeps {
  const found = overrides.found ?? { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe" };
  return {
    env: overrides.env ?? {},
    platform: "darwin",
    now: () => new Date("2026-12-21T00:00:00Z"),
    findExecutable: (name) => Promise.resolve(found[name] ?? null),
    run: (command: string, options: RunOptions) => {
      if (command === "/bin/claude" && options.args[0] === "auth") {
        const auth = overrides.auth ?? result({ stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "private@example.com" }) });
        return auth instanceof Error ? Promise.reject(auth) : Promise.resolve(auth);
      }
      return Promise.resolve(result({ stdout: `${command.split("/").pop() ?? ""} version 7.0\nmore` }));
    },
  };
}

const byId = (r: Awaited<ReturnType<typeof runStartupChecks>>, id: string) => r.checks.find((c) => c.id === id);

describe("runStartupChecks", () => {
  it("is ready when everything is in place", async () => {
    const r = await runStartupChecks(deps({}));
    expect(r.ready).toBe(true);
    expect(r.checks.map((c) => c.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(byId(r, "ffmpeg")?.detail).toBe("ffmpeg version 7.0");
  });

  it("never echoes account details from claude auth status", async () => {
    const r = await runStartupChecks(deps({}));
    expect(JSON.stringify(r)).not.toContain("private@example.com");
  });

  it("fails when ANTHROPIC_API_KEY is set, in any case", async () => {
    const r = await runStartupChecks(deps({ env: { anthropic_api_key: "sk-x" } }));
    expect(byId(r, "api-key-env")?.status).toBe("fail");
    expect(r.ready).toBe(false);
    expect(JSON.stringify(r)).not.toContain("sk-x");
  });

  it("ignores an empty ANTHROPIC_API_KEY", async () => {
    const r = await runStartupChecks(deps({ env: { ANTHROPIC_API_KEY: "  " } }));
    expect(byId(r, "api-key-env")?.status).toBe("ok");
  });

  it("fails when Claude Code is signed in with an API key", async () => {
    const r = await runStartupChecks(deps({ auth: result({ stdout: JSON.stringify({ authMethod: "api_key" }) }) }));
    expect(byId(r, "claude-login")?.status).toBe("fail");
    expect(byId(r, "claude-login")?.detail).toContain("api_key");
  });

  it("fails when not signed in (exit code 1, no JSON)", async () => {
    const r = await runStartupChecks(deps({ auth: result({ exitCode: 1, stdout: "Not logged in" }) }));
    expect(byId(r, "claude-login")?.status).toBe("fail");
  });

  it("warns when the status cannot be read", async () => {
    const r = await runStartupChecks(deps({ auth: result({ exitCode: 0, stdout: "garbage" }) }));
    expect(byId(r, "claude-login")?.status).toBe("warn");
    expect(r.ready).toBe(true);
  });

  it("fails both Claude checks when claude is missing", async () => {
    const r = await runStartupChecks(deps({ found: { claude: null, ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe" } }));
    expect(byId(r, "claude-installed")?.status).toBe("fail");
    expect(byId(r, "claude-login")?.status).toBe("fail");
  });

  it("fails when ffmpeg is missing", async () => {
    const r = await runStartupChecks(deps({ found: { claude: "/bin/claude", ffmpeg: null, ffprobe: "/bin/ffprobe" } }));
    expect(byId(r, "ffmpeg")?.status).toBe("fail");
    expect(byId(r, "ffmpeg")?.fix).toContain("brew install ffmpeg");
  });
});

describe("createCheckRunner", () => {
  it("shares one in-flight run between concurrent callers", async () => {
    let calls = 0;
    const base = deps({});
    const runner = createCheckRunner({
      ...base,
      findExecutable: (name) => {
        if (name === "claude") calls += 1;
        return base.findExecutable(name);
      },
    });
    const [a, b] = await Promise.all([runner.run(), runner.run()]);
    expect(a).toBe(b);
    expect(calls).toBe(1);
    expect(runner.latest()).toBe(a);
  });

  it("reports every run to the callback, including re-checks", async () => {
    const seen: boolean[] = [];
    const runner = createCheckRunner(deps({}), (r) => {
      seen.push(r.ready);
    });
    await runner.run();
    await runner.run();
    expect(seen).toEqual([true, true]);
  });
});
