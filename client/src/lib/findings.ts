import type { AuditFinding, FindingSeverity } from "@powsy/shared";

const RANK: Readonly<Record<FindingSeverity, number>> = { blocking: 0, warning: 1, info: 2 };

/** Blocking first, then warnings, then info. Keeps the server's order within each group. */
export function sortFindings(findings: readonly AuditFinding[]): AuditFinding[] {
  return [...findings].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

/** Keys from what each finding says; a repeat of the same finding gets "#2", "#3". Findings have no id. */
export function findingKeys(findings: readonly AuditFinding[]): string[] {
  const seen = new Map<string, number>();
  return findings.map((f) => {
    const base = [f.severity, f.check, f.videoId ?? "", f.platform ?? "", f.message].join("|");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}#${String(n)}`;
  });
}
