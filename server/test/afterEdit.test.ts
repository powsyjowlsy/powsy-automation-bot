import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { DEFAULT_EDITOR, DEFAULT_LOADER, DEFAULT_RVS, type AuditFinding, type EditorParams, type RvsParams } from "@powsy/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editsForVideo, finalClipPath } from "../src/media/edits.js";
import { ingestUpload } from "../src/media/upload.js";
import { getVideo } from "../src/media/videos.js";
import { Worker } from "../src/pipeline/worker.js";
import { saveBotSettings } from "../src/settings/botSettings.js";
import { UNDERSTOOD, captionsFor, claudeOk, createHarness, readyReport, result, reviewOk, type Harness } from "./harness.js";

let h: Harness;

beforeEach(() => {
  h = createHarness();
  h.claude = () => claudeOk(captionsFor(["tiktok"]));
});

afterEach(() => {
  h.cleanup();
});

const WEAK = {
  verdict: "revise",
  problems: [
    { code: "picture", message: "The picture is very dark." },
    { code: "sound", message: "A loud hum covers the voice." },
  ],
  change: { trim: "keep", startAtSec: 0, captions: "keep" },
};

const probeJson = (width: number, height: number, seconds: number): string =>
  JSON.stringify({ streams: [{ codec_type: "video", width, height }, { codec_type: "audio" }], format: { format_name: "mov,mp4", duration: String(seconds) } });

const rvs = (over: Partial<RvsParams>): void => {
  expect(saveBotSettings(h.db, "rvs", { ...DEFAULT_RVS, ...over }).ok).toBe(true);
};
const editor = (over: Partial<EditorParams>): void => {
  expect(saveBotSettings(h.db, "editor", { ...DEFAULT_EDITOR, ...over }).ok).toBe(true);
};

async function load(): Promise<string> {
  const r = await ingestUpload(
    { db: h.db, dataDir: h.dataDir, loader: DEFAULT_LOADER, run: h.run, findExecutable: h.findExecutable, now: () => h.clock, maxBytes: 1024 * 1024 },
    "clip.mp4",
    Readable.from([Buffer.from("video-bytes-1")]),
  );
  if (!r.ok) throw new Error(r.error);
  return r.video.id;
}

async function runBatch(id: string): Promise<string> {
  const batch = await h.pipeline.startBatch([id]);
  const worker = new Worker({ db: h.db, pipeline: h.pipeline, now: () => h.clock });
  for (let i = 0; i < 50 && (await worker.runOnce()); i++) {
    // run every due job
  }
  return batch.id;
}

const audit = (batchId: string): AuditFinding[] => h.pipeline.mustGetBatch(batchId).audit?.findings ?? [];
const found = (batchId: string, check: string): string[] => audit(batchId).filter((f) => f.check === check).map((f) => `${f.severity}: ${f.message}`);
const sha = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
const clipOf = (id: string): string => path.join(h.dataDir, "edited", `${id}-1.mp4`);

describe("after the edit", () => {
  it("hands over the edited clip and leaves the original as it was", async () => {
    // A 20 s landscape clip with two quiet stretches.
    let made = 20;
    h.ffmpeg = (call) => {
      if (call.args.some((a) => a.startsWith("silencedetect="))) return result({ stderr: "silence_start: 5\nsilence_end: 7.5\nsilence_start: 12\nsilence_end: 14\n" });
      if (call.args.at(-1)?.endsWith(".part.mp4") === true) {
        const kept = new Set([...call.args.join(" ").matchAll(/between\(n,(\d+),(\d+)\)/g)].map((m) => `${m[1]}-${m[2]}`));
        made = [...kept].reduce((sum, k) => sum + Number(k.split("-")[1]) - Number(k.split("-")[0]) + 1, 0) / DEFAULT_EDITOR.fps;
      }
      return null;
    };
    h.probe = (file) => result({ stdout: file.endsWith(".part.mp4") ? probeJson(1080, 1920, made) : probeJson(1280, 720, 20) });

    const id = await load();
    const original = getVideo(h.db, id)?.storedPath ?? "";
    const before = sha(original);
    const batchId = await runBatch(id);

    expect(h.pipeline.mustGetBatch(batchId)).toMatchObject({ state: "done", stage: "finished" });
    expect(editsForVideo(h.db, id, 20)).toMatchObject([{ state: "passed", plan: { mode: "edit", cutCount: 2 } }]);
    expect(finalClipPath(h.db, { id, storedPath: original }, batchId)).toBe(clipOf(id));
    const payload = h.pipeline.handoff(batchId);
    expect(payload.posts.map((p) => p.filePath)).toEqual([clipOf(id)]);
    expect(payload.promptText).toContain(`File: ${clipOf(id)}`);
    expect(payload.promptText).not.toContain(original);
    expect(sha(original)).toBe(before);
    expect(found(batchId, "checkEdits")).toEqual([]);
    expect(found(batchId, "checkFilesExist")).toEqual([]);
  });

  it("hands over the original when editing is off", async () => {
    editor({ enabled: false });
    const id = await load();
    const batchId = await runBatch(id);
    expect(h.pipeline.handoff(batchId).posts.map((p) => p.filePath)).toEqual([getVideo(h.db, id)?.storedPath]);
  });

  it("raises the missing file when the edited clip was deleted before the audit", async () => {
    const id = await load();
    h.claude = () => {
      rmSync(clipOf(id));
      return claudeOk(captionsFor(["tiktok"]));
    };
    const batchId = await runBatch(id);
    expect(found(batchId, "checkFilesExist")).toEqual(["blocking: The clip for clip.mp4 is missing on this computer."]);
  });

  it.each([
    ["advisory", "warning"],
    ["blocking", "blocking"],
  ] as const)("reports a failed review as %s settings say", async (strictness, severity) => {
    rvs({ strictness });
    h.review = (call) => reviewOk(call, WEAK);
    const id = await load();
    const batchId = await runBatch(id);
    expect(found(batchId, "checkEdits")).toEqual([`${severity}: The review found a problem in clip.mp4: The picture is very dark. A loud hum covers the voice.`]);
    expect(h.pipeline.mustGetBatch(batchId).audit?.ok).toBe(severity === "warning");
  });

  it.each([
    ["advisory", "warning"],
    ["blocking", "blocking"],
  ] as const)("reports a clip nobody could review as %s settings say", async (strictness, severity) => {
    rvs({ strictness });
    h.review = () => result({ exitCode: 1, stderr: "something broke" });
    const id = await load();
    const batchId = await runBatch(id);
    expect(found(batchId, "checkEdits")).toEqual([`${severity}: clip.mp4 could not be reviewed. Watch it before posting.`]);
  });

  it("warns once that captions are not on the video", async () => {
    editor({ burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, enabled: true } });
    h.report = readyReport(false);
    // Without Gemini, Claude looks at still frames before it writes the captions.
    h.claude = (call) => claudeOk((call.stdin ?? "").includes("frame_1.jpg") ? UNDERSTOOD : captionsFor(["tiktok"]));
    const id = await load();
    const batchId = await runBatch(id);
    expect(h.pipeline.mustGetBatch(batchId).state).toBe("done");
    expect(found(batchId, "checkEdits")).toEqual(["warning: clip.mp4 has no captions on the video. Captions were left out: Gemini isn't ready."]);
  });
});
