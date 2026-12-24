// Builds Powsy.exe with the C# compiler that comes with Windows. It only knows C# 5.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * `testHooks` builds the copy that the check script runs: it opens no browser and shows no
 * window. The copy people get has none of that in it.
 */
export function compileLauncher({ outDir, version = "0.0.0", testHooks = false }) {
  mkdirSync(outDir, { recursive: true });
  const about = path.join(outDir, "About.g.cs");
  writeFileSync(
    about,
    [
      "using System.Reflection;",
      '[assembly: AssemblyTitle("Powsy Automation Bot")]',
      '[assembly: AssemblyProduct("Powsy Automation Bot")]',
      `[assembly: AssemblyVersion(${JSON.stringify(`${version}.0`)})]`,
      `[assembly: AssemblyInformationalVersion(${JSON.stringify(version)})]`,
      "",
    ].join("\n"),
  );
  const exe = path.join(outDir, "Powsy.exe");
  const sources = readdirSync(HERE)
    .filter((name) => name.endsWith(".cs"))
    .map((name) => path.join(HERE, name));
  const csc = path.join(process.env["WINDIR"] ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  const icon = path.join(HERE, "powsy.ico");
  const args = [
    "/nologo",
    "/utf8output",
    "/target:winexe",
    "/platform:anycpu",
    "/optimize+",
    "/warn:4",
    "/warnaserror+",
    `/win32manifest:${path.join(HERE, "app.manifest")}`,
    `/win32icon:${icon}`,
    `/resource:${icon},powsy.ico`,
    "/reference:System.dll",
    "/reference:System.Drawing.dll",
    "/reference:System.Windows.Forms.dll",
    ...(testHooks ? ["/define:TEST_HOOKS"] : []),
    `/out:${exe}`,
    ...sources,
    about,
  ];
  try {
    execFileSync(csc, args, { encoding: "utf8", stdio: "pipe", windowsHide: true });
  } catch (err) {
    throw new Error(`The launcher did not compile.\n${err.stdout ?? ""}${err.stderr ?? ""}`, { cause: err });
  }
  return exe;
}
