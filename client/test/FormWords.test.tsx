import { DEFAULT_EDITOR, DEFAULT_RVS, DEFAULT_SEO, type BotId, type BotParamsMap } from "@powsy/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api, LoadedSettings } from "../src/api";
import { BotSettingsModal } from "../src/panels/BotSettingsModal";

function open<K extends BotId>(id: K, params: BotParamsMap[K]): void {
  const loaded: LoadedSettings<K> = { bot: id, params, source: "saved", savedWasInvalid: false, updatedAt: null };
  const api = { fetchBotSettings: vi.fn(() => Promise.resolve(loaded)) } as unknown as Api;
  render(<BotSettingsModal id={id} api={api} onClosed={() => undefined} />);
}

describe("settings hints", () => {
  it("tells what the Video Editor does with size, cuts and captions", async () => {
    open("editor", DEFAULT_EDITOR);
    expect(await screen.findByText("Wide and square videos keep their whole picture, over a blurred copy of it.")).toBeTruthy();
    expect(screen.getByText("Your original video is never changed.")).toBeTruthy();
    expect(screen.getByText("Gemini listens for the timing, which uses one more AI call per video. Without Gemini, clips go on without captions.")).toBeTruthy();
  });

  it("tells what a review costs", async () => {
    open("rvs", DEFAULT_RVS);
    expect(await screen.findByText("Each review uses one AI call from the batch budget. Claude looks at still frames; Gemini watches the clip.")).toBeTruthy();
    expect(screen.getByText("Each re-edit is reviewed again, which uses one more AI call.")).toBeTruthy();
  });

  it("tells what captions cost", async () => {
    open("seo", DEFAULT_SEO);
    expect(await screen.findByText("Captions use 2 AI calls per video: Gemini watches it, Claude writes the captions.")).toBeTruthy();
  });
});
