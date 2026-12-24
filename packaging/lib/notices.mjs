// The notices that the libraries and Node ask to be passed on with the app.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const LICENCE = /^(licen[cs]e|copying)([.-].*)?$/i;
const NOTICE = /^notice([.-].*)?$/i;

const read = (file) => readFileSync(file, "utf8").replace(/\r\n?/g, "\n").trim();

/** The name of a hand-added text, for a package that does not ship its own. */
const handFile = (name) => `${name.replace("/", "__")}.txt`;

function textsOf({ name, dir, file: only }, handDir) {
  if (only !== undefined) return [read(only)];
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  let licences = names.filter((file) => LICENCE.test(file)).map((file) => read(path.join(dir, file)));
  const hand = path.join(handDir, handFile(name));
  if (licences.length === 0 && existsSync(hand)) licences = [read(hand)];
  if (licences.length === 0) return null;
  return [...licences, ...names.filter((file) => NOTICE.test(file)).map((file) => read(path.join(dir, file)))];
}

/**
 * `items` have name, version (not all have one), license and the folder they are in, or `file`,
 * the licence text itself. Stops when a text is missing.
 */
export function buildNotices(items, handDir) {
  const missing = [];
  const parts = items.map((item) => {
    const title = [item.name, item.version].filter(Boolean).join(" ");
    const texts = textsOf(item, handDir);
    if (texts === null) missing.push(title);
    return [title, `Licence: ${item.license}`, "", (texts ?? []).join("\n\n")].join("\n");
  });
  if (missing.length > 0) {
    throw new Error(`No licence text for: ${missing.join(", ")}.\nAdd it, with where it comes from, as packaging/notices/<name>.txt.`);
  }
  const line = `\n\n${"-".repeat(72)}\n\n`;
  return `Powsy Automation Bot includes the work of others. Each part keeps its own licence.${line}${parts.join(line)}\n`;
}
