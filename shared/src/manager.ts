import { z } from "zod";
import { PlatformSchema } from "./platforms.js";

export const FindingSeveritySchema = z.enum(["info", "warning", "blocking"]);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

export const AuditFindingSchema = z.object({
  severity: FindingSeveritySchema,
  /** Which check raised it, e.g. "checkCaptions". */
  check: z.string().min(1).max(60),
  message: z.string().min(1).max(500),
  videoId: z.string().nullable(),
  platform: PlatformSchema.nullable(),
});
export type AuditFinding = z.infer<typeof AuditFindingSchema>;

export const ManagerAuditReportSchema = z.object({
  batchId: z.string().min(1),
  at: z.iso.datetime(),
  /** False when any finding is blocking. */
  ok: z.boolean(),
  findings: z.array(AuditFindingSchema),
  cliCallsUsed: z.number().int().nonnegative(),
  cliCallsBudget: z.number().int().positive(),
});
export type ManagerAuditReport = z.infer<typeof ManagerAuditReportSchema>;
