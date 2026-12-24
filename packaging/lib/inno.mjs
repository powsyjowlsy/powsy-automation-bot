// Inno Setup 6, which turns the staged folder into the installer.
import path from "node:path";

const WHERE = ["Get it from https://jrsoftware.org/isdl.php (version 6.7), or run: winget install JRSoftware.InnoSetup"].join("\n");

/** The compiler in the person's own programs, or in Program Files. */
export function findIscc(env, exists) {
  const roots = [
    env["LOCALAPPDATA"] && path.win32.join(env["LOCALAPPDATA"], "Programs"),
    env["ProgramFiles(x86)"],
    env["ProgramFiles"],
  ];
  const found = roots
    .filter(Boolean)
    .map((root) => path.win32.join(root, "Inno Setup 6", "ISCC.exe"))
    .find((file) => exists(file));
  if (found === undefined) throw new Error(`Inno Setup 6 is not installed, and it is needed to make the installer.\n${WHERE}`);
  return found;
}

/** `banner` is what ISCC prints first. */
export function checkIsccVersion(banner) {
  if (!/Inno Setup 6 Command-Line Compiler/.test(banner)) throw new Error(`The installer is made with Inno Setup 6 only.\n${WHERE}`);
}

export function isccArgs({ version, stageDir, outDir, rootDir, script }) {
  return [`/DAppVersion=${version}`, `/DStageDir=${stageDir}`, `/DOutDir=${outDir}`, `/DRootDir=${rootDir}`, script];
}

/** The files the compiler says it put into the installer, as paths from the staged folder with "/". */
export function compressedFiles(log, stageDir) {
  const prefix = `${stageDir}\\`.toLowerCase();
  return log
    .split(/\r?\n/)
    .map((line) => /^\s*Compressing: (.+?)(\s+\([\d.]+\))?\s*$/.exec(line)?.[1])
    .filter((file) => file !== undefined && file.toLowerCase().startsWith(prefix))
    .map((file) => file.slice(prefix.length).split("\\").join("/"))
    .sort();
}
