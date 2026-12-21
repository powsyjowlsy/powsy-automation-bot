import { describe, expect, it } from "vitest";
import { rewriteOrigin } from "../devProxy";

const API = "http://127.0.0.1:4317";

describe("rewriteOrigin", () => {
  it("rewrites the Vite dev origins to the API origin", () => {
    expect(rewriteOrigin("http://127.0.0.1:5173", 5173, API)).toBe(API);
    expect(rewriteOrigin("http://localhost:5173", 5173, API)).toBe(API);
    expect(rewriteOrigin("HTTP://LOCALHOST:5173", 5173, API)).toBe(API);
  });

  it("leaves every other origin alone so the server guard still refuses it", () => {
    expect(rewriteOrigin("https://evil.example", 5173, API)).toBeNull();
    expect(rewriteOrigin("http://127.0.0.1:5174", 5173, API)).toBeNull();
    expect(rewriteOrigin("http://127.0.0.1:5173.evil.example", 5173, API)).toBeNull();
    expect(rewriteOrigin(undefined, 5173, API)).toBeNull();
  });
});
