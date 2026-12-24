import { describe, expect, it } from "vitest";
import { TOOL_IDS, TOOLS, ToolIdSchema, ToolsReportSchema, type ToolStatus } from "../src/index.js";

const status = (tool: ToolStatus["tool"]): ToolStatus => ({ tool, state: "idle", canInstall: true, problem: null });

describe("the tools the app can install", () => {
  it("are three names and nothing else", () => {
    expect(TOOL_IDS).toEqual(["claude-code", "antigravity", "ffmpeg"]);
    for (const name of ["", "ffprobe", "Claude-Code", "claude-code ", "../ffmpeg", "Gyan.FFmpeg", "constructor"]) expect(ToolIdSchema.safeParse(name).success, name).toBe(false);
  });

  it("each have an official page", () => {
    expect(TOOL_IDS.map((id) => TOOLS[id].page)).toEqual([
      "https://code.claude.com/docs/en/setup",
      "https://antigravity.google/docs/cli/install",
      "https://ffmpeg.org/download.html",
    ]);
  });

  it("have one entry each in the report, with nothing extra", () => {
    const report = { tools: TOOL_IDS.map(status) };
    expect(ToolsReportSchema.parse(report)).toEqual(report);
    expect(ToolsReportSchema.safeParse({ tools: [status("ffmpeg")] }).success).toBe(false);
    expect(ToolsReportSchema.safeParse({ tools: TOOL_IDS.map((id) => ({ ...status(id), command: "winget" })) }).success).toBe(false);
  });
});
