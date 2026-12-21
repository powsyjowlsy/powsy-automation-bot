import { describe, expect, it } from "vitest";
import { INTERRUPTED_MESSAGE, checkExtension, describeUploadFailure, extensionOf } from "../src/lib/uploadErrors";

describe("extensionOf", () => {
  it("lower-cases the last extension", () => {
    expect(extensionOf("Clip.MP4")).toBe(".mp4");
    expect(extensionOf("a.tar.gz")).toBe(".gz");
    expect(extensionOf("noext")).toBe("");
    expect(extensionOf(".hidden")).toBe("");
    expect(extensionOf("trailing.")).toBe("");
  });
});

describe("checkExtension", () => {
  it("refuses formats the Loader does not accept, in the server's words", () => {
    expect(checkExtension("notes.txt", [".mp4", ".mov"])).toBe("Only .mp4, .mov files are accepted. Change this in Loader settings.");
    expect(checkExtension("clip", [".mp4"])).toBe("Only .mp4 files are accepted. Change this in Loader settings.");
  });

  it("lets accepted formats through", () => {
    expect(checkExtension("clip.MOV", [".mp4", ".mov"])).toBeNull();
  });
});

describe("describeUploadFailure", () => {
  it("never reports a dropped connection as success", () => {
    expect(describeUploadFailure(0, null)).toBe(INTERRUPTED_MESSAGE);
    expect(INTERRUPTED_MESSAGE).toMatch(/refused or interrupted/);
  });

  it("uses the server's message when it sent one", () => {
    expect(describeUploadFailure(413, "The file is larger than 1 MB.")).toBe("The file is larger than 1 MB.");
    expect(describeUploadFailure(415, "This file is not a playable .mp4 video.")).toBe("This file is not a playable .mp4 video.");
  });

  it("words each status when the server sent no message", () => {
    expect(describeUploadFailure(413, null)).toMatch(/too large/);
    expect(describeUploadFailure(415, null)).toMatch(/format/);
    expect(describeUploadFailure(409, null)).toMatch(/already loaded/);
    expect(describeUploadFailure(500, null)).toBe("The server answered 500.");
  });
});
