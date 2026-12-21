import { DEFAULT_LOADER, DEFAULT_SCHEDULER, DEFAULT_SEO, type BotId, type BotParamsMap } from "@powsy/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type LoadedSettings } from "../src/api";
import { BotSettingsModal } from "../src/panels/BotSettingsModal";

function fakeApi<K extends BotId>(id: K, params: BotParamsMap[K], over: Partial<Api> = {}, savedWasInvalid = false) {
  const loaded: LoadedSettings<K> = { bot: id, params, source: "saved", savedWasInvalid, updatedAt: null };
  const saveBotSettings = vi.fn((_id: BotId, p: unknown) => Promise.resolve({ ...loaded, params: p }));
  const api = {
    fetchBotSettings: vi.fn(() => Promise.resolve(loaded)),
    saveBotSettings,
    ...over,
  } as unknown as Api;
  return { api, saveBotSettings };
}

describe("BotSettingsModal", () => {
  it("marks a bad slot time, focuses it and saves nothing (AC-7)", async () => {
    const user = userEvent.setup();
    const { api, saveBotSettings } = fakeApi("scheduler", DEFAULT_SCHEDULER);
    render(<BotSettingsModal id="scheduler" api={api} onClosed={() => undefined} />);
    const time = await screen.findByLabelText("Slot 3 time");
    await user.clear(time);
    await user.type(time, "25:00");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Use 24-hour time, like 18:00.")).toBeTruthy();
    expect(document.activeElement).toBe(time);
    expect(time.getAttribute("aria-invalid")).toBe("true");
    expect(saveBotSettings).not.toHaveBeenCalled();
  });

  it("clears a field's message when it changes", async () => {
    const user = userEvent.setup();
    const { api } = fakeApi("scheduler", DEFAULT_SCHEDULER);
    render(<BotSettingsModal id="scheduler" api={api} onClosed={() => undefined} />);
    const time = await screen.findByLabelText("Slot 1 time");
    await user.clear(time);
    await user.type(time, "99:99");
    await user.tab();
    expect(await screen.findByText("Use 24-hour time, like 18:00.")).toBeTruthy();
    await user.clear(time);
    expect(screen.queryByText("Use 24-hour time, like 18:00.")).toBeNull();
  });

  it("adds a rule chip, saves and closes (AC-8)", async () => {
    const user = userEvent.setup();
    const onClosed = vi.fn();
    const { api, saveBotSettings } = fakeApi("seo", DEFAULT_SEO);
    render(<BotSettingsModal id="seo" api={api} onClosed={onClosed} />);
    await user.type(await screen.findByLabelText("New rule"), "No profanity{Enter}");
    expect(within(screen.getByRole("list", { name: "Rules" })).getByText("No profanity")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(onClosed).toHaveBeenCalled();
    });
    expect(saveBotSettings).toHaveBeenCalledWith("seo", expect.objectContaining({ customRules: ["No profanity"] }));
  });

  it("maps the server's issues to fields and focuses the first one", async () => {
    const user = userEvent.setup();
    const { api } = fakeApi("scheduler", DEFAULT_SCHEDULER, {
      saveBotSettings: vi.fn(() =>
        Promise.reject(new ApiError("Some settings are not valid.", 400, { issues: [{ path: "maxPostsPerDay", message: "Too big: expected number to be <=24" }] })),
      ),
    });
    render(<BotSettingsModal id="scheduler" api={api} onClosed={() => undefined} />);
    await screen.findByLabelText("Time zone");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Use 24 or less.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Most posts a day"));
    expect(screen.getByRole("alert").textContent).toContain("Some settings are not valid.");
  });

  it("says when saved settings no longer fit (EC-004)", async () => {
    const { api } = fakeApi("loader", DEFAULT_LOADER, {}, true);
    render(<BotSettingsModal id="loader" api={api} onClosed={() => undefined} />);
    expect(await screen.findByText(/defaults are in use until you save/)).toBeTruthy();
  });

  it("asks twice before resetting unsaved changes, and never saves on reset (AC-17)", async () => {
    const user = userEvent.setup();
    const { api, saveBotSettings } = fakeApi("loader", { ...DEFAULT_LOADER, stagingDir: "mine" });
    render(<BotSettingsModal id="loader" api={api} onClosed={() => undefined} />);
    const dir = await screen.findByLabelText("Staging folder");
    await user.type(dir, "2");
    await user.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect((dir as HTMLInputElement).value).toBe("mine2");
    await user.click(screen.getByRole("button", { name: "Press again to reset" }));
    expect((dir as HTMLInputElement).value).toBe("staging");
    expect(saveBotSettings).not.toHaveBeenCalled();
  });

  it("asks twice before closing with unsaved changes", async () => {
    const user = userEvent.setup();
    const onClosed = vi.fn();
    const { api } = fakeApi("loader", DEFAULT_LOADER);
    render(<BotSettingsModal id="loader" api={api} onClosed={onClosed} />);
    await user.type(await screen.findByLabelText("Staging folder"), "x");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Press again to close without saving" })).toBeTruthy();
    fireEvent(document.querySelector("dialog") as HTMLDialogElement, new Event("cancel", { cancelable: true }));
    expect(await screen.findByText(/Press Escape or the close button again/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Press again to close without saving" }));
    await waitFor(() => {
      expect(onClosed).toHaveBeenCalled();
    });
  });
});
