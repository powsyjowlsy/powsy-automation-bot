import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultRepoRoot } from "../src/config.js";
import { FONTS, type FontEntry } from "../src/fonts/catalog.js";
import { downloadFont, fontUrl, type Fetch } from "../src/fonts/download.js";
import { FontStore } from "../src/fonts/store.js";

/* Downloads run over real HTTP, from a server in this process that stands in for the font site. */

const shipped = path.join(defaultRepoRoot(), "server", "fonts");
const FILE = Buffer.from("a small file that stands in for a font");
const small = (bytes = FILE.length): FontEntry & { folder: string } => ({
  id: "small", name: "Small", file: "Small-Bold.ttf", family: "Small", bold: true, bytes,
  sha256: createHash("sha256").update(FILE).digest("hex"), licence: "Lato-OFL.txt", folder: "small",
});

let site: Server;
let answer: RequestListener;
let asked: { url: string | undefined; headers: IncomingHttpHeaders }[];
let wanted: string[];
let viaSite: Fetch;

beforeEach(async () => {
  asked = [];
  wanted = [];
  answer = (_req, res) => res.end(FILE);
  site = createServer((req, res) => {
    asked.push({ url: req.url, headers: req.headers });
    answer(req, res);
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const { port } = site.address() as AddressInfo;
  viaSite = (url, init) => {
    wanted.push(url);
    return fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, init);
  };
});
afterEach(async () => {
  site.closeAllConnections();
  await new Promise((done) => site.close(done));
});

const get = (entry = small(), more: { timeLimitMs?: number; signal?: AbortSignal; fetch?: Fetch } = {}): Promise<Buffer> =>
  downloadFont(entry, { fetch: viaSite, signal: new AbortController().signal, ...more });

describe("downloading a font", () => {
  it("asks one fixed address over HTTPS and says nothing about the user", async () => {
    expect((await get()).equals(FILE)).toBe(true);
    expect(wanted).toEqual(["https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/small/Small-Bold.ttf"]);
    const headers: IncomingHttpHeaders = asked[0]?.headers ?? {};
    for (const name of ["cookie", "authorization", "referer", "origin"]) expect(headers[name]).toBeUndefined();
    expect(JSON.stringify(headers).toLowerCase()).not.toMatch(/powsy|windows|win32/);
  });

  it("makes a plain address for every font in the library", () => {
    for (const entry of FONTS) {
      if (entry.folder === null) continue;
      expect(fontUrl({ ...entry, folder: entry.folder })).toMatch(/^https:\/\/raw\.githubusercontent\.com\/google\/fonts\/[0-9a-f]{40}\/ofl\/[a-z]+\/[A-Za-z]+-(?:Bold|Regular)\.ttf$/);
    }
  });

  it("throws away a file of the right size with the wrong contents, and one that is cut short", async () => {
    answer = (_req, res) => res.end(Buffer.alloc(FILE.length));
    await expect(get()).rejects.toMatchObject({ status: 502, message: expect.stringContaining("thrown away") as string });
    answer = (_req, res) => res.end(FILE.subarray(0, 10));
    await expect(get()).rejects.toMatchObject({ status: 502, message: expect.stringContaining("thrown away") as string });
  });

  it("hangs up as soon as more arrives than the font is long", async () => {
    let hungUp = false;
    answer = (_req, res) => {
      const more = setInterval(() => res.write(Buffer.alloc(1024)), 5);
      res.on("close", () => {
        hungUp = true;
        clearInterval(more);
      });
    };
    await expect(get()).rejects.toMatchObject({ status: 502, message: expect.stringContaining("thrown away") as string });
    await expect.poll(() => hungUp).toBe(true);
  });

  it("does not follow a redirect", async () => {
    answer = (req, res) => (req.url === "/elsewhere" ? res.end(FILE) : res.writeHead(302, { location: "/elsewhere" }).end());
    await expect(get()).rejects.toMatchObject({ status: 502 });
    expect(asked).toHaveLength(1);
  });

  it("says what went wrong: an error page, no internet, too slow, the app closing", async () => {
    answer = (_req, res) => res.writeHead(404).end("not found");
    await expect(get()).rejects.toMatchObject({ status: 502, message: "Small could not be downloaded: the font site answered with error 404." });
    await expect(get(small(), { fetch: () => fetch("http://127.0.0.1:1/") })).rejects.toMatchObject({ status: 502, message: expect.stringContaining("Check your internet") as string });
    answer = (_req, res) => res.write("a"); // Starts, then never ends.
    await expect(get(small(), { timeLimitMs: 60 })).rejects.toMatchObject({ status: 504, message: expect.stringContaining("too long") as string });
    const closing = new AbortController();
    const cutOff = get(small(), { signal: closing.signal });
    closing.abort();
    await expect(cutOff).rejects.toMatchObject({ status: 503 });
  });
});

describe("the downloaded fonts", () => {
  let dir: string;
  let store: FontStore;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "powsy-library-"));
    store = new FontStore({ builtIn: shipped, downloaded: dir }, viaSite);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists every font and which can be used", async () => {
    const { fonts } = await store.list();
    expect(fonts).toHaveLength(17);
    expect(fonts.filter((f) => f.installed).map((f) => f.id)).toEqual(["montserrat", "poppins", "anton", "bebas-neue", "inter"]);
    expect(fonts.every((f) => f.builtIn === f.installed)).toBe(true);
  });

  it("keeps nothing of a file that fails its check", async () => {
    await expect(store.download("lato")).rejects.toMatchObject({ status: 502 });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("fetches a font once when it is asked for twice at the same time, and can try again after a failure", async () => {
    const both = await Promise.allSettled([store.download("lato"), store.download("lato")]);
    expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(asked).toHaveLength(1);
    await expect(store.download("lato")).rejects.toThrow();
    expect(asked).toHaveLength(2);
  });

  it("refuses to remove a font that is still arriving", async () => {
    answer = (_req, res) => res.write("a");
    const running = store.download("lato");
    const ended = expect(running).rejects.toMatchObject({ status: 503 });
    expect(() => store.remove("lato")).toThrow("still being downloaded");
    await store.stop();
    await ended;
  });

  it("removes a downloaded font with its licence, and only that", () => {
    mkdirSync(dir, { recursive: true });
    for (const name of ["Lato-Bold.ttf", "Lato-OFL.txt", "Kanit-Bold.ttf"]) writeFileSync(path.join(dir, name), "x");
    expect(store.remove("lato")).toBe(true);
    expect(store.remove("lato")).toBe(false);
    expect(readdirSync(dir)).toEqual(["Kanit-Bold.ttf"]);
  });

  it("never touches the app's own fonts or an unknown one", async () => {
    expect(() => store.remove("inter")).toThrow("comes with the app");
    expect(existsSync(path.join(shipped, "Inter-Bold.ttf"))).toBe(true);
    await expect(store.download("inter")).rejects.toMatchObject({ status: 409 });
    await expect(store.download("comic")).rejects.toMatchObject({ status: 404 });
    expect(asked).toEqual([]);
  });
});

describe("a download that works", () => {
  // A font that comes with the app, listed as if it had to be downloaded.
  const known = FONTS.map((f) => (f.id === "inter" ? { ...f, folder: "inter" } : f));
  let dir: string;
  let store: FontStore;
  beforeEach(() => {
    dir = path.join(mkdtempSync(path.join(os.tmpdir(), "powsy-library-")), "fonts");
    store = new FontStore({ builtIn: shipped, downloaded: dir }, viaSite, known);
    answer = (_req, res) => res.end(readFileSync(path.join(shipped, "Inter-Bold.ttf")));
  });
  afterEach(() => {
    rmSync(path.dirname(dir), { recursive: true, force: true });
  });

  it("saves the font with its licence, ready for captions, and fetches it once", async () => {
    expect((await store.forCaptions("inter"))?.note).toContain("Inter is not on this computer");
    expect(await Promise.all([store.download("inter"), store.download("inter")])).toEqual([true, false]);
    expect(await store.download("inter")).toBe(false);
    expect(asked).toHaveLength(1);
    expect(readdirSync(dir).sort()).toEqual(["Inter-Bold.ttf", "Inter-OFL.txt"]);
    expect(await store.forCaptions("inter")).toMatchObject({ main: { entry: { id: "inter" } }, note: null });
    expect((await store.list()).fonts.find((f) => f.id === "inter")).toMatchObject({ builtIn: false, installed: true });
    expect(store.remove("inter")).toBe(true);
    expect(await store.load("inter")).toBeNull();
  });

  it("replaces a damaged file", async () => {
    mkdirSync(dir);
    writeFileSync(path.join(dir, "Inter-Bold.ttf"), "damaged");
    expect(await store.download("inter")).toBe(true);
    expect(await store.load("inter")).not.toBeNull();
  });

  it("leaves nothing behind when the file can't be saved", async () => {
    mkdirSync(path.join(dir, "Inter-Bold.ttf"), { recursive: true }); // A folder is in the way.
    await expect(store.download("inter")).rejects.toMatchObject({ status: 500, message: expect.stringContaining("could not be saved") as string });
    expect(readdirSync(dir)).toEqual(["Inter-Bold.ttf"]);
  });
});
