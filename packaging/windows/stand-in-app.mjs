// Takes the app's place when check-launcher.mjs tries the launcher. STAND_IN says how it behaves.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import process from "node:process";
import { setInterval, setTimeout } from "node:timers";

const plan = JSON.parse(process.env["STAND_IN"] ?? "{}");
const recordFile = process.env["STAND_IN_RECORD"];
const earlier = existsSync(recordFile) ? readFileSync(recordFile, "utf8").split('"event":"start"').length - 1 : 0;
const record = (entry) => appendFileSync(recordFile, `${JSON.stringify(entry)}\n`);
const port = Number(process.env["POWSY_PORT"]);

record({
  event: "start",
  pid: process.pid,
  port,
  args: process.argv.slice(2),
  execArgv: process.execArgv,
  cwd: process.cwd(),
  data: process.env["POWSY_DATA_DIR"],
  nodeVars: Object.keys(process.env).filter((name) => /^NODE_/i.test(name)),
  passedOn: process.env["STAND_IN_PASSED_ON"],
});

/** Far more than a pipe holds. Where nobody reads, this never returns. */
function flood(megabytes) {
  const lines = `${"x".repeat(99)}\n`.repeat(100);
  for (let i = 0; i < megabytes * 100; i++) {
    process.stdout.write(lines);
    process.stderr.write(lines);
  }
}

let ending = false;
function end() {
  if (ending || plan.mode === "hang") return;
  ending = true;
  record({ event: "end", pid: process.pid });
  if (plan.mode === "big") flood(1);
  setTimeout(() => process.exit(0), plan.stopDelay ?? 0);
}
process.stdin.on("end", end).on("close", end).on("error", end).resume();
process.stdout.on("error", () => undefined);
process.stderr.on("error", () => undefined);
setInterval(() => undefined, 1000);

if (plan.mode === "fail") {
  process.stderr.write("The stand-in was told to fail.\n");
  process.exit(1);
}
if (plan.mode === "taken" && earlier < plan.times) process.exit(3);

setTimeout(() => {
  if (plan.mode === "big") flood(3);
  const server = createServer((_request, response) => response.end("stand-in"));
  server.on("error", () => process.exit(3));
  server.listen(port, "127.0.0.1", () => {
    const address = plan.mode === "badready" ? "http://example.com" : `http://127.0.0.1:${port}`;
    process.stdout.write(`A line before.\nPOWSY_READY ${address}\n`);
    if (plan.mode === "die") setTimeout(() => process.exit(1), 700);
  });
}, plan.delay ?? 0);
