import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { AuditFindings } from "../src/batch/AuditFindings";
import { appStore } from "../src/store/useAppStore";
import { finding } from "./batchFixtures";

const report = (ok: boolean, findings: ReturnType<typeof finding>[]) => ({ batchId: "b1", at: "2026-12-21T10:05:00.000Z", ok, findings, cliCallsUsed: 2, cliCallsBudget: 40 });

describe("AuditFindings", () => {
  beforeEach(() => {
    appStore.setState({ videos: [] });
  });

  it("lists blocking first, then warnings, then info, with the video and platform (AC-10)", () => {
    appStore.setState({
      videos: [
        {
          id: "v1",
          originalName: "noodles.mp4",
          sha256: "d".repeat(64),
          storedPath: "C:/x/noodles.mp4",
          audioPath: null,
          durationMs: 58_000,
          width: 1080,
          height: 1920,
          sizeBytes: 1000,
          batchTag: null,
          status: "ready",
          createdAt: "2026-12-21T10:00:00.000Z",
          note: null,
          edit: null,
        },
      ],
    });
    render(<AuditFindings audit={report(false, [finding("info", "Two posts share a slot."), finding("warning", "Caption is long."), finding("blocking", "TikTok caption is missing.", { videoId: "v1", platform: "tiktok" })])} />);
    expect(screen.getByText("Audit found 1 problem to fix before posting.")).toBeTruthy();
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items.map((li) => li.className)).toEqual(["finding finding-blocking", "finding finding-warning", "finding finding-info"]);
    expect(items[0]?.textContent).toContain("Blocking: TikTok caption is missing.");
    expect(items[0]?.textContent).toContain("noodles.mp4, TikTok");
  });

  it("says the audit passed and names the warnings", () => {
    render(<AuditFindings audit={report(true, [finding("warning", "Caption is long.")])} />);
    expect(screen.getByText("Audit passed with 1 warning. Posting can go ahead.")).toBeTruthy();
  });

  it("has an empty state for no findings", () => {
    render(<AuditFindings audit={report(true, [])} />);
    expect(screen.getByText("No findings. Everything the Bot Manager checks looks fine.")).toBeTruthy();
  });
});
