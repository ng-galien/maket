import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { launchArguments, portFree, recordServer, stopRecordedServer } from "./leftover-server.mjs";

const SERVER_ENTRY = join(dirname(dirname(fileURLToPath(import.meta.url))), "packages", "server", "index.ts");
const children: ChildProcess[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const child of children.splice(0))
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function folder() {
  const home = mkdtempSync(join(tmpdir(), "maket-leftover-"));
  directories.push(home);
  return { home, file: join(home, "server.pid") };
}

async function idle(...args: string[]): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)", SERVER_ENTRY, ...args], {
    stdio: "ignore",
  });
  children.push(child);
  await once(child, "spawn");
  return child;
}

const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

describe("the server a killed start:postgres left running", () => {
  it("stops the server the command started for this folder", async () => {
    const { home, file } = folder();
    const marks = launchArguments(home);
    const server = await idle(...marks);
    recordServer(file, server.pid as number, marks);
    const exited = once(server, "exit");
    expect(await stopRecordedServer(file, home)).toMatchObject({ outcome: "stopped" });
    await exited;
    expect(existsSync(file)).toBe(false);
  });

  it("signals nothing when the pid file names another Maket server of this repository", async () => {
    const { home, file } = folder();
    const lure = await idle();
    writeFileSync(file, String(lure.pid));
    const verdict = await stopRecordedServer(file, home, { graceMs: 0 });
    expect(verdict.outcome).toBe("kept");
    expect(verdict.message).toContain("nothing was stopped");
    await new Promise((done) => setTimeout(done, 300));
    expect(alive(lure)).toBe(true);
  });

  it("signals nothing when a well-formed record names a process without this command's marks", async () => {
    const { home, file } = folder();
    const lure = await idle();
    recordServer(file, lure.pid as number, launchArguments(home));
    expect((await stopRecordedServer(file, home, { graceMs: 0 })).outcome).toBe("kept");
    await new Promise((done) => setTimeout(done, 300));
    expect(alive(lure)).toBe(true);
  });

  it("signals nothing to the server another folder's command started", async () => {
    const { home, file } = folder();
    const other = folder();
    const marks = launchArguments(other.home);
    const neighbour = await idle(...marks);
    recordServer(file, neighbour.pid as number, marks);
    expect((await stopRecordedServer(file, home, { graceMs: 0 })).outcome).toBe("kept");
    await new Promise((done) => setTimeout(done, 300));
    expect(alive(neighbour)).toBe(true);
  });

  it("signals nothing to a process whose pid was reused since the record", async () => {
    const { home, file } = folder();
    const marks = launchArguments(home);
    const server = await idle(...marks);
    writeFileSync(file, JSON.stringify({ pid: server.pid, started: "Thu Jan  1 00:00:00 1970", args: marks }));
    expect((await stopRecordedServer(file, home, { graceMs: 0 })).outcome).toBe("kept");
    await new Promise((done) => setTimeout(done, 300));
    expect(alive(server)).toBe(true);
  });

  it("does nothing for a server that already ended, or without record", async () => {
    const { home, file } = folder();
    expect(await stopRecordedServer(file, home)).toEqual({ outcome: "none" });
    const marks = launchArguments(home);
    const server = await idle(...marks);
    recordServer(file, server.pid as number, marks);
    server.kill("SIGKILL");
    await once(server, "exit");
    expect(await stopRecordedServer(file, home)).toEqual({ outcome: "none" });
  });

  it("tells whether the port is taken", async () => {
    const holder = createServer();
    await new Promise<void>((done) => holder.listen(0, "127.0.0.1", done));
    const address = holder.address();
    const port = typeof address === "object" && address ? address.port : 0;
    expect(await portFree(port)).toBe(false);
    await new Promise<void>((done) => holder.close(() => done()));
    expect(await portFree(port)).toBe(true);
  });
});
