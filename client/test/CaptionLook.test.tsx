import { DEFAULT_EDITOR, type CaptionFont, type EditorParams } from "@powsy/shared";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type FontAction } from "../src/api";
import { BotSettingsModal } from "../src/panels/BotSettingsModal";
import { PREVIEW_DELAY_MS, STILL_SEC } from "../src/panels/forms/CaptionPreview";

const font = (id: string, name: string, builtIn: boolean, installed: boolean): CaptionFont => ({ id, name, sizeBytes: 656_544, builtIn, installed });

let play: ReturnType<typeof vi.fn>;
let made: string[];
let revoked: string[];

beforeEach(() => {
  vi.useFakeTimers();
  made = [];
  revoked = [];
  play = vi.fn(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play as unknown as () => Promise<void>);
  URL.createObjectURL = () => {
    const url = `blob:${String(made.length + 1)}`;
    made.push(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    revoked.push(url);
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Lets promises settle and this much time pass. */
async function pass(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function open(captions: Partial<EditorParams["burnCaptions"]> = {}, over: Partial<Api> = {}) {
  let fonts = [font("montserrat", "Montserrat", true, true), font("poppins", "Poppins", true, true), font("lato", "Lato", false, false), font("kanit", "Kanit", false, true)];
  const params: EditorParams = { ...DEFAULT_EDITOR, burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, enabled: true, ...captions } };
  const fake = {
    fetchBotSettings: vi.fn(() => Promise.resolve({ bot: "editor", params, source: "saved", savedWasInvalid: false, updatedAt: null })),
    saveBotSettings: vi.fn((_id: string, p: unknown) => Promise.resolve({ bot: "editor", params: p, source: "saved", savedWasInvalid: false, updatedAt: null })),
    fetchFonts: vi.fn(() => Promise.resolve(fonts)),
    changeFont: vi.fn((id: string, action: FontAction) => {
      fonts = fonts.map((f) => (f.id === id ? { ...f, installed: action === "download" } : f));
      return Promise.resolve(fonts);
    }),
    fetchCaptionPreview: vi.fn<Api["fetchCaptionPreview"]>(() => Promise.resolve(new Blob(["clip"]))),
  };
  const view = render(<BotSettingsModal id="editor" api={{ ...fake, ...over } as unknown as Api} onClosed={() => undefined} />);
  await pass();
  return { fake, view };
}

const button = (name: string | RegExp): HTMLElement => screen.getByRole("button", { name });
const video = (): HTMLVideoElement => screen.getByLabelText("Made-up clip with your captions");

describe("caption choices", () => {
  it("shows them only when captions are on", async () => {
    const { fake } = await open({ enabled: false });
    expect(screen.queryByRole("group", { name: "Look" })).toBeNull();
    expect(fake.fetchFonts).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Burn captions into the clip"));
    await pass();
    expect(screen.getByRole("group", { name: "Look" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Preview" })).toBeTruthy();
  });

  it("saves the look, size, position, animation and font", async () => {
    const { fake } = await open();
    for (const name of ["White card", "Large", "Middle", "Slide up", "Poppins"]) fireEvent.click(screen.getByRole("radio", { name }));
    fireEvent.click(button("Save"));
    await pass();
    expect(fake.saveBotSettings).toHaveBeenCalledWith(
      "editor",
      expect.objectContaining({ burnCaptions: { enabled: true, stylePreset: "card", size: "large", position: "middle", animation: "slide", font: "poppins" } }),
    );
  });
});

describe("caption preview", () => {
  it("waits for the choices to settle, then asks once for the last ones", async () => {
    const { fake } = await open();
    fireEvent.click(screen.getByRole("radio", { name: "Bold" }));
    await pass(PREVIEW_DELAY_MS - 1);
    fireEvent.click(screen.getByRole("radio", { name: "Yellow" }));
    await pass(PREVIEW_DELAY_MS - 1);
    expect(fake.fetchCaptionPreview).not.toHaveBeenCalled();
    await pass(1);
    expect(fake.fetchCaptionPreview).toHaveBeenCalledTimes(1);
    expect(fake.fetchCaptionPreview.mock.calls[0]?.[0]).toEqual({
      look: { stylePreset: "yellow", size: "medium", position: "low", font: "montserrat", animation: "none" },
      resolution: { width: 1080, height: 1920 },
    });
  });

  it("plays once by itself, and again when asked", async () => {
    await open();
    await pass(PREVIEW_DELAY_MS);
    expect(video().src).toBe("blob:1");
    expect(video().autoplay).toBe(true);
    expect(video().loop).toBe(false);
    video().currentTime = 2;
    fireEvent.click(button("Play again"));
    expect(video().currentTime).toBe(0);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("ends the request before it on a change, and lets go of old clips", async () => {
    const { fake, view } = await open();
    await pass(PREVIEW_DELAY_MS);
    fireEvent.click(screen.getByRole("radio", { name: "Bold" }));
    expect(fake.fetchCaptionPreview.mock.calls[0]?.[1].aborted).toBe(true);
    expect(video().src).toBe("blob:1");
    await pass(PREVIEW_DELAY_MS);
    expect(video().src).toBe("blob:2");
    expect(revoked).toEqual(["blob:1"]);
    view.unmount();
    expect(revoked).toEqual(["blob:1", "blob:2"]);
  });

  it("ignores a late answer to an old request", async () => {
    let answer: (file: Blob) => void = () => undefined;
    const first = new Promise<Blob>((resolve) => {
      answer = resolve;
    });
    const fetchCaptionPreview = vi.fn().mockReturnValueOnce(first).mockResolvedValue(new Blob(["new"]));
    await open({}, { fetchCaptionPreview });
    await pass(PREVIEW_DELAY_MS);
    fireEvent.click(screen.getByRole("radio", { name: "Bold" }));
    answer(new Blob(["old"]));
    await pass();
    expect(made).toEqual([]);
    await pass(PREVIEW_DELAY_MS);
    expect(made).toEqual(["blob:1"]);
  });

  it("shows a still with reduced motion", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    await open();
    await pass(PREVIEW_DELAY_MS);
    expect(video().autoplay).toBe(false);
    fireEvent.loadedMetadata(video());
    expect(video().currentTime).toBe(STILL_SEC);
    expect(play).not.toHaveBeenCalled();
    expect(button("Play")).toBeTruthy();
  });

  it("asks for nothing while the output size is not valid", async () => {
    const { fake } = await open();
    fireEvent.change(screen.getByLabelText(/^Width/), { target: { value: "101" } });
    await pass(PREVIEW_DELAY_MS * 2);
    expect(fake.fetchCaptionPreview).not.toHaveBeenCalled();
    expect(screen.getByText("Fix the output size to see a preview.")).toBeTruthy();
  });

  it("says why there is no preview, and tries again when asked", async () => {
    const fetchCaptionPreview = vi.fn().mockRejectedValueOnce(new ApiError("There is no preview: FFmpeg was not found on this computer.", 503)).mockResolvedValue(new Blob(["clip"]));
    await open({}, { fetchCaptionPreview });
    await pass(PREVIEW_DELAY_MS);
    expect(screen.getByRole("alert").textContent).toBe("There is no preview: FFmpeg was not found on this computer.");
    fireEvent.click(button("Try again"));
    await pass(PREVIEW_DELAY_MS);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(video()).toBeTruthy();
  });

  it("does not show a preview the server dropped for a newer one as an error", async () => {
    await open({}, { fetchCaptionPreview: vi.fn(() => Promise.reject(new ApiError("The preview was stopped because a newer one was asked for.", 409))) });
    await pass(PREVIEW_DELAY_MS);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/newer one/)).toBeNull();
    expect(button("Try again")).toBeTruthy();
  });
});

describe("more fonts", () => {
  const rows = (): HTMLElement => screen.getByRole("list", { name: "More fonts" });

  it("offers only the fonts on this computer as a choice, and the others for download with their size", async () => {
    await open();
    expect(screen.queryByRole("radio", { name: "Lato" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Kanit" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "More fonts" })).toBeNull();
    fireEvent.click(button("More fonts"));
    expect(within(rows()).getAllByRole("listitem")).toHaveLength(2);
    expect(within(rows()).getAllByText("641.2 KB")).toHaveLength(2);
  });

  it("downloads, then uses the font from the same button, which keeps focus", async () => {
    let finish: () => void = () => undefined;
    const changeFont = vi.fn(
      () =>
        new Promise<CaptionFont[]>((resolve) => {
          finish = () => {
            resolve([font("lato", "Lato", false, true)]);
          };
        }),
    );
    await open({}, { changeFont });
    fireEvent.click(button("More fonts"));
    const main = button("Download Lato");
    main.focus();
    fireEvent.click(main);
    expect(main.textContent).toBe("Downloading... Lato");
    fireEvent.click(main);
    expect(changeFont).toHaveBeenCalledTimes(1);
    finish();
    await pass();
    expect(main.textContent).toBe("Use this font Lato");
    expect(document.activeElement).toBe(main);
    fireEvent.click(main);
    expect(main.textContent).toBe("In use Lato");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Lato" }).checked).toBe(true);
  });

  it("shows why a download failed, beside that font", async () => {
    await open({}, { changeFont: vi.fn(() => Promise.reject(new ApiError("Lato took too long to download.", 504))) });
    fireEvent.click(button("More fonts"));
    fireEvent.click(button("Download Lato"));
    await pass();
    expect(screen.getByRole("alert").closest("li")?.textContent).toContain("Lato took too long to download.");
    expect(button("Download Lato").getAttribute("aria-disabled")).toBe("false");
  });

  it("removes a font only on the second press, and focus stays on its row", async () => {
    const { fake } = await open();
    fireEvent.click(button("More fonts"));
    fireEvent.click(button("Remove Kanit"));
    expect(fake.changeFont).not.toHaveBeenCalled();
    fireEvent.click(button("Press again to remove Kanit"));
    await pass();
    expect(fake.changeFont).toHaveBeenCalledWith("kanit", "remove");
    expect(document.activeElement).toBe(button("Download Kanit"));
    expect(screen.queryByRole("radio", { name: "Kanit" })).toBeNull();
  });

  it("says when the saved font is missing, and draws a new preview once it is there", async () => {
    const { fake } = await open({ font: "lato" });
    const note = /Lato is not on this computer, so captions will use Montserrat/;
    expect(screen.getByText(note)).toBeTruthy();
    await pass(PREVIEW_DELAY_MS);
    expect(fake.fetchCaptionPreview).toHaveBeenCalledTimes(1);
    fireEvent.click(button("Download Lato"));
    await pass();
    await pass(PREVIEW_DELAY_MS);
    expect(screen.queryByText(note)).toBeNull();
    expect(fake.fetchCaptionPreview).toHaveBeenCalledTimes(2);
  });

  it("keeps the other choices when the fonts cannot be listed", async () => {
    const fetchFonts = vi.fn().mockRejectedValueOnce(new ApiError("The server answered 500.", 500)).mockResolvedValue([font("montserrat", "Montserrat", true, true)]);
    await open({}, { fetchFonts });
    expect(screen.getByText("The fonts could not be listed. The server answered 500.")).toBeTruthy();
    fireEvent.click(button("Try again"));
    await pass();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Montserrat" }).checked).toBe(true);
  });
});
