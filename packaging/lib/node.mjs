// The Node that is put into the installer. To move to another version, change both constants;
// the checksum is the one in SHASUMS256.txt next to the download.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

export const NODE_VERSION = "24.24.0";
export const NODE_SHA256 = "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc";
export const NODE_FOLDER = `node-v${NODE_VERSION}-win-x64`;
export const NODE_ZIP = `${NODE_FOLDER}.zip`;
export const NODE_URL = `https://nodejs.org/dist/v${NODE_VERSION}/${NODE_ZIP}`;

function check(file, expected) {
  const found = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (found !== expected) {
    throw new Error(`The checksum of ${file} is wrong, so the build stops.\nExpected ${expected}\nFound    ${found}`);
  }
}

/** The checked zip in `cacheDir`, downloaded first when it is not there. A kept file is checked again. */
export async function nodeZip(cacheDir, { download, sha256 = NODE_SHA256 }) {
  const file = path.join(cacheDir, NODE_ZIP);
  if (existsSync(file)) {
    check(file, sha256);
    return file;
  }
  mkdirSync(cacheDir, { recursive: true });
  const part = `${file}.part`;
  try {
    await download(NODE_URL, part);
    check(part, sha256);
    renameSync(part, file);
  } finally {
    rmSync(part, { force: true });
  }
  return file;
}

/** For the tar that comes with Windows, which reads zip files. */
export function unzipArgs(zip, outDir) {
  return ["-xf", zip, "-C", outDir, `${NODE_FOLDER}/node.exe`, `${NODE_FOLDER}/LICENSE`];
}
