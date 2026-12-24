import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name) => readFileSync(new globalThis.URL(name, import.meta.url), "utf8").replace(/\r/g, "");
const script = read("../windows/powsy.iss");
/** Without comments, which may name what the script must not do. */
const code = script.replace(/^\s*;.*$/gm, "").replace(/\{[ \n][^{}]*[ \n]\}/g, "").replace(/\/\/.*$/gm, "");

const section = (name) => {
  const body = code.split(/^\[(\w+)\]$/m);
  const at = body.indexOf(name);
  return at < 0 ? [] : body[at + 1].split("\n").map((line) => line.trim()).filter(Boolean);
};

describe("powsy.iss", () => {
  it("installs for one person, with no folder page", () => {
    expect(section("Setup")).toEqual(
      expect.arrayContaining([
        "PrivilegesRequired=lowest",
        "DefaultDirName={localappdata}\\Programs\\Powsy Automation Bot",
        "DisableDirPage=yes",
        "ArchitecturesAllowed=x64compatible",
        "ArchitecturesInstallIn64BitMode=x64compatible",
        "MinVersion=10.0",
        "CloseApplications=no",
        "RestartApplications=no",
      ]),
    );
    expect(code).toMatch(/^AppId=\{\{[0-9A-F-]{36}\}$/m);
    expect(code).toMatch(/^LicenseFile=.*LICENSE$/m);
  });

  it("removes only the old program before an update", () => {
    expect(section("InstallDelete")).toEqual(['Type: filesandordirs; Name: "{app}\\app"', 'Type: filesandordirs; Name: "{app}\\node"']);
  });

  it("has no code path that deletes or moves the data or log folder", () => {
    expect(section("UninstallDelete")).toEqual([]);
    expect(code).not.toMatch(/\b(DelTree|DeleteFile|RemoveDir|RenameFile|FileCopy|CopyFile)\b/);
    expect(code).not.toMatch(/\b(rmdir|rd|del|erase|move|cmd\.exe|powershell)\b/i);
    // The data folder is named once, in the words shown after removing.
    expect(code.match(/\{localappdata\}\\Powsy Automation Bot/g)).toHaveLength(1);
    expect(code).toMatch(/ExpandConstant\('\{localappdata\}\\Powsy Automation Bot'\)/);
  });

  it("says after removing where the data is and what it holds", () => {
    expect(script).toMatch(/videos/);
    expect(script).toMatch(/Claude sign-in/);
    expect(script).toMatch(/sign out/);
  });

  it("asks before closing an open Powsy, except in silent mode", () => {
    expect(code).toContain("'--quit'");
    expect(code).toMatch(/not WizardSilent\(\)/);
    expect(code).toMatch(/not UninstallSilent\(\)/);
    const name = /const string Name = @"([^"]+)"/.exec(read("../windows/Shell.cs"))[1];
    expect(code).toContain(`'${name}.Running'`);
  });

  it("offers a desktop icon that is off, and opening Powsy at the end", () => {
    expect(section("Tasks")[0]).toMatch(/Name: "desktopicon".*Flags: unchecked/);
    expect(section("Run")[0]).toMatch(/Powsy\.exe.*Open Powsy.*postinstall.*skipifsilent/);
    expect(section("Icons")[0]).toContain("{autoprograms}");
  });
});
