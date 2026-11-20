/**
 * leftover-server — the record of the server `npm run start:postgres` starts
 * for one folder, and the stop of that server when a killed launch left it
 * running. A signal goes only to the process the record names when it is
 * still that same process: same start time, and a command line carrying
 * the folder and the launch token the command gave it. In any doubt,
 * nothing is stopped.
 */

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";

/** The arguments that mark a server started by the command for `home`. */
export function launchArguments(home, token = randomUUID()) {
  return [`--maket-start-postgres-home=${home}`, `--maket-start-postgres-launch=${token}`];
}

function ps(pid, field) {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", `${field}=`], { encoding: "utf-8", stdio: "pipe" }).trim();
  } catch {
    return "";
  }
}

/** Record the server `pid` started with `args` in `file`. */
export function recordServer(file, pid, args) {
  writeFileSync(file, JSON.stringify({ pid, started: ps(pid, "lstart"), args }));
}

function readRecord(file) {
  try {
    const record = JSON.parse(readFileSync(file, "utf-8"));
    const valid =
      Number.isInteger(record?.pid) &&
      record.pid > 0 &&
      typeof record.started === "string" &&
      record.started !== "" &&
      Array.isArray(record.args) &&
      record.args.length === 2 &&
      record.args.every((arg) => typeof arg === "string");
    return valid ? record : null;
  } catch {
    return null;
  }
}

/** Whether the process `record.pid` is still the one the record describes. */
function isRecordedServer(record, home) {
  const [homeArgument] = launchArguments(home, "");
  if (record.args[0] !== homeArgument || !record.args[1].startsWith("--maket-start-postgres-launch=")) return false;
  if (ps(record.pid, "lstart") !== record.started) return false;
  const command = ps(record.pid, "command");
  return record.args.every((arg) => command.includes(arg));
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Stop the server recorded in `file` for `home` if it still runs; the
 * outcome says what was done: "none" (no record, or its process ended),
 * "stopped", or "kept" (the record does not name that server, nothing
 * signalled). The record is removed in every case.
 */
export async function stopRecordedServer(file, home, { graceMs = 10_000 } = {}) {
  if (!existsSync(file)) return { outcome: "none" };
  const record = readRecord(file);
  rmSync(file, { force: true });
  if (!record) return { outcome: "kept", message: `${file} is not a record of this command; nothing was stopped.` };
  if (ps(record.pid, "lstart") === "") return { outcome: "none" };
  if (!isRecordedServer(record, home))
    return {
      outcome: "kept",
      message: `Process ${record.pid} named by ${file} is not the server this command started for ${home}; nothing was stopped.`,
    };
  process.kill(record.pid, "SIGTERM");
  for (let waited = 0; waited < graceMs && isRecordedServer(record, home); waited += 200) await pause(200);
  if (isRecordedServer(record, home)) process.kill(record.pid, "SIGKILL");
  return { outcome: "stopped", message: `Stopped the server ${record.pid} a previous launch left running.` };
}

/** Whether nothing listens on `port` of 127.0.0.1. */
export function portFree(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}
