import { z } from "zod";

/*
 * The programs the app needs from somebody else, and what the page knows about installing
 * them. The page can only name one of these. What is run for a name is fixed on the server.
 */

export const TOOL_IDS = ["claude-code", "antigravity", "ffmpeg"] as const;
export const ToolIdSchema = z.enum(TOOL_IDS);
export type ToolId = z.infer<typeof ToolIdSchema>;

export const TOOLS: Readonly<Record<ToolId, { readonly name: string; /** Where its makers say how to install it. */ readonly page: string }>> = {
  "claude-code": { name: "Claude Code", page: "https://code.claude.com/docs/en/setup" },
  antigravity: { name: "Antigravity", page: "https://antigravity.google/docs/cli/install" },
  ffmpeg: { name: "FFmpeg", page: "https://ffmpeg.org/download.html" },
};

export const ToolStatusSchema = z.strictObject({
  tool: ToolIdSchema,
  /** `installing`: its window is open. `checking`: the app looks for the tool. */
  state: z.enum(["idle", "installing", "checking"]),
  /** False when this computer has nothing the app could install it with. Then there is only the official page. */
  canInstall: z.boolean(),
  /** Why the last install did not work. */
  problem: z.string().max(300).nullable(),
});
export type ToolStatus = z.infer<typeof ToolStatusSchema>;

export const ToolsReportSchema = z.strictObject({
  /** One entry per tool. */
  tools: z.array(ToolStatusSchema).length(TOOL_IDS.length),
});
export type ToolsReport = z.infer<typeof ToolsReportSchema>;
