import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (name) => readFileSync(new globalThis.URL(name, import.meta.url), "utf8").replace(/\r/g, "");
const SCRIPT = fileURLToPath(new globalThis.URL("../windows/check-installer.ps1", import.meta.url));
const check = read("../windows/check-installer.ps1");
const installer = read("../windows/powsy.iss");
const workflow = read("../../.github/workflows/ci.yml");
const job = workflow.slice(workflow.indexOf("\n  installer:"));

const CI_NAMES = ["CI", "GITHUB_ACTIONS", "RUNNER_ENVIRONMENT"];
const BUILD_MACHINE = { CI: "true", GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" };

/**
 * Runs the script with home folders in a scratch folder and an installer that does not exist,
 * so that it can harm nothing even if it did not refuse. PowerShell can make folders of its own
 * in the profile, so that one is apart from the two the script works in.
 */
function run(ci) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "powsy-check-refusal-"));
  const data = path.join(scratch, "data");
  const profile = path.join(scratch, "profile");
  mkdirSync(data);
  mkdirSync(profile);
  /** Everything in the script's folders, and in the profile whatever has the app's name. */
  const left = () => [...readdirSync(data), ...readdirSync(profile, { recursive: true }).filter((name) => /powsy/i.test(name))];
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !CI_NAMES.includes(key.toUpperCase())));
    Object.assign(env, ci, { LOCALAPPDATA: data, APPDATA: data, USERPROFILE: profile });
    const powershell = path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Setup", path.join(scratch, "none.exe")];
    try {
      execFileSync(powershell, args, { env, encoding: "utf8", stdio: "pipe", windowsHide: true });
      return { code: 0, text: "", left: left() };
    } catch (err) {
      return { code: err.status, text: `${err.stdout}${err.stderr}`, left: left() };
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe("check-installer.ps1", () => {
  it.runIf(process.platform === "win32")(
    "does nothing anywhere but on a build machine of GitHub",
    () => {
      const cases = [{}, ...Object.keys(BUILD_MACHINE).map((left) => ({ ...BUILD_MACHINE, [left]: left === "RUNNER_ENVIRONMENT" ? "self-hosted" : "" }))];
      for (const ci of cases) {
        const { code, text, left } = run(ci);
        expect(code, JSON.stringify(ci)).toBe(2);
        expect(text).toContain("Nothing was done.");
        expect(left).toEqual([]);
      }
    },
    60_000,
  );

  it("knows the installed program, its entry and its data folder as the installer makes them", () => {
    const id = /^AppId=\{(\{[0-9A-F-]{36}\})$/m.exec(installer)[1];
    expect(check).toContain(`Uninstall\\${id}_is1`);
    expect(check).toContain("Programs\\Powsy Automation Bot");
    expect(check).toContain("'Powsy Automation Bot'");
    expect(check).toContain("'/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'");
  });

  it("counts what still runs also when nothing does", () => {
    expect(check).toContain("@(Get-Ours).Count");
    expect(check).not.toMatch(/(?<!@)\(Get-Ours\)/);
  });

  it("never prints the session answer or token", () => {
    const printed = check.split("\n").filter((line) => /Write-(Host|Output|Warning)|Console\]::|throw |::warning/.test(line));
    expect(printed.join("\n")).not.toMatch(/\$(session|token)|\.Token\b|\.token\b/i);
  });
});

describe("the installer job", () => {
  it("builds, checks and uploads nothing, with read access only and a time limit", () => {
    expect(existsSync(SCRIPT)).toBe(true);
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(job).toContain("name: Windows installer");
    expect(job).toContain("runs-on: windows-latest");
    expect(job).toContain("timeout-minutes: 20");
    expect(job).toContain("run: npm run package:windows");
    expect(job).toContain("run: ./packaging/windows/check-installer.ps1");
    expect(job).not.toMatch(/upload|release|: write/i);
  });
});
