import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkIsccVersion, compressedFiles, findIscc, isccArgs } from "../lib/inno.mjs";

const env = { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local", "ProgramFiles(x86)": "C:\\PF86", ProgramFiles: "C:\\PF" };
const own = "C:\\Users\\a\\AppData\\Local\\Programs\\Inno Setup 6\\ISCC.exe";

describe("Inno Setup", () => {
  it("looks in the person's own programs first, then Program Files", () => {
    expect(findIscc(env, () => true)).toBe(own);
    expect(findIscc(env, (file) => file.startsWith("C:\\PF86"))).toBe("C:\\PF86\\Inno Setup 6\\ISCC.exe");
    expect(findIscc(env, (file) => file.startsWith("C:\\PF\\"))).toBe("C:\\PF\\Inno Setup 6\\ISCC.exe");
  });

  it("says how to get it when it is missing", () => {
    expect(() => findIscc(env, () => false)).toThrow(/Inno Setup 6 is not installed.*jrsoftware\.org/s);
  });

  it("stops on another main version", () => {
    expect(() => checkIsccVersion("Inno Setup 6 Command-Line Compiler\n")).not.toThrow();
    expect(() => checkIsccVersion("Inno Setup 7 Command-Line Compiler\n")).toThrow(/Inno Setup 6/);
    expect(() => checkIsccVersion("")).toThrow(/Inno Setup 6/);
  });

  it("passes the version and folders to the script", () => {
    expect(isccArgs({ version: "0.2.0", stageDir: "S", outDir: "O", rootDir: "R", script: "powsy.iss" })).toEqual(["/DAppVersion=0.2.0", "/DStageDir=S", "/DOutDir=O", "/DRootDir=R", "powsy.iss"]);
  });

  it("reads which files went into the installer", () => {
    const stage = path.win32.join("C:\\a b", "stage");
    const log = ["Compiler engine version: Inno Setup 6.7.1", "   Compressing: C:\\a b\\stage\\Powsy.exe   (0.2.0.0)", "   Compressing: C:\\a b\\stage\\app\\x (1).js", "   Compressing Setup program executable"].join("\r\n");
    expect(compressedFiles(log, stage)).toEqual(["Powsy.exe", "app/x (1).js"]);
  });
});
