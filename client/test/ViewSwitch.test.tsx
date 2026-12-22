import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { ViewSwitch } from "../src/components/ViewSwitch";
import { VIEW_KEY } from "../src/lib/viewPref";
import { appStore } from "../src/store/useAppStore";

const radio = (name: string): HTMLInputElement => screen.getByRole<HTMLInputElement>("radio", { name });

describe("ViewSwitch", () => {
  beforeEach(() => {
    window.localStorage.clear();
    appStore.setState({ view: "office" });
  });

  it("is a View group with the current view checked", () => {
    render(<ViewSwitch />);
    expect(screen.getByRole("group", { name: "View" })).toBeTruthy();
    expect(radio("Office").checked).toBe(true);
    expect(radio("Canvas").checked).toBe(false);
  });

  it("sets and saves the chosen view", async () => {
    const user = userEvent.setup();
    render(<ViewSwitch />);
    await user.click(radio("Canvas"));
    expect(appStore.getState().view).toBe("canvas");
    expect(window.localStorage.getItem(VIEW_KEY)).toBe("canvas");
  });

  it("gives each copy its own radio group", () => {
    render(
      <>
        <ViewSwitch />
        <ViewSwitch />
      </>,
    );
    const offices = screen.getAllByRole<HTMLInputElement>("radio", { name: "Office" });
    expect(new Set(offices.map((o) => o.name)).size).toBe(2);
    expect(offices.every((o) => o.checked)).toBe(true);
  });
});
