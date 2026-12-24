import { z } from "zod";
import { EngineIdSchema } from "./engines.js";

/*
 * What the page knows about the two accounts the app works with. Account details
 * such as emails, links and codes have no field here on purpose: they never leave
 * the official tools.
 */

export const ConnectionStateSchema = z.enum([
  "checking",
  "not-installed",
  "not-signed-in",
  "signing-in",
  "waiting-to-disconnect",
  "disconnecting",
  "connected",
  "wrong-account",
  "unknown",
]);
export type ConnectionState = z.infer<typeof ConnectionStateSchema>;

/** One limit of a plan, such as "5 hours", and the share of it that is left. */
export const QuotaRowSchema = z.strictObject({
  name: z.string().max(80),
  window: z.string().max(40),
  /** 1 is untouched, 0 is used up. */
  remaining: z.number().min(0).max(1),
  resetsAt: z.iso.datetime().nullable(),
});
export type QuotaRow = z.infer<typeof QuotaRowSchema>;

export const ConnectionSchema = z.strictObject({
  engine: EngineIdSchema,
  state: ConnectionStateSchema,
  detail: z.string().max(300),
  fix: z.string().max(300).nullable(),
  /** When the sign-in itself runs out. Only Claude says so. */
  signInEndsAt: z.iso.datetime().nullable(),
  /** Null when the tool doesn't report it. */
  quota: z.array(QuotaRowSchema).max(20).nullable(),
});
export type Connection = z.infer<typeof ConnectionSchema>;

/** Why all work is paused, and since when. Only the user ends a hold. */
export const HoldSchema = z.strictObject({
  reason: z.enum(["sign-in-lost", "disconnect", "extra-usage"]),
  engine: EngineIdSchema,
  at: z.iso.datetime(),
});
export type Hold = z.infer<typeof HoldSchema>;

export const ConnectionsReportSchema = z.strictObject({
  /** One entry per engine. */
  connections: z.array(ConnectionSchema).length(2),
  hold: HoldSchema.nullable(),
  appVersion: z.string().max(40),
});
export type ConnectionsReport = z.infer<typeof ConnectionsReportSchema>;
