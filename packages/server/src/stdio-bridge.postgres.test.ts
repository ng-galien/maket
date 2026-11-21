import { spawn } from "node:child_process";
import crypto from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
	getDefaultEnvironment,
	StdioClientTransport,
} from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";
import { applicationUrl } from "../tests/postgres.js";
import { type MaketServer, startMaketServer } from "./server.js";
import { createConfig } from "./services/config.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const BRIDGE = join(ROOT, "packages/stdio-bridge/src/index.ts");
const directories: string[] = [];
const servers: MaketServer[] = [];
const pids: number[] = [];

afterEach(async () => {
	for (const pid of pids.splice(0)) {
		try {
			process.kill(pid, "SIGTERM");
		} catch {}
	}
	for (const server of servers.splice(0)) await server.close().catch(() => {});
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function folder(prefix: string): string {
	const directory = mkdtempSync(join(tmpdir(), prefix));
	directories.push(directory);
	return directory;
}

function freePort(): Promise<number> {
	return new Promise((done, fail) => {
		const probe = createServer();
		probe.once("error", fail);
		probe.listen(0, "127.0.0.1", () => {
			const address = probe.address();
			probe.close(() =>
				done(typeof address === "object" && address ? address.port : 0),
			);
		});
	});
}

/** Run the bridge CLI without blocking the server of this test process. */
function runBridgeCommand(
	command: string,
	env: Record<string, string>,
	timeoutMs: number,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
	return new Promise((done) => {
		const child = spawn(
			process.execPath,
			[join(ROOT, "node_modules/tsx/dist/cli.mjs"), BRIDGE, command],
			{ cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		child.on("exit", (status) => {
			clearTimeout(timer);
			done({ status, stdout, stderr });
		});
	});
}

function bridgeEnvironment(extra: Record<string, string>) {
	const base: Record<string, string> = {};
	for (const [name, value] of Object.entries(getDefaultEnvironment()))
		if (!name.startsWith("MAKET_")) base[name] = value;
	return { ...base, ...extra };
}

async function startTenants(tenants: string[]) {
	const dataDir = folder("maket-pg-bridge-server-");
	const server = await startMaketServer({
		config: createConfig({
			packageDir: ROOT,
			packaged: true,
			env: {
				MAKET_DATA_DIR: dataDir,
				MAKET_PORT: "0",
				MAKET_BIND_HOST: "127.0.0.1",
				MAKET_POSTGRES_URL: applicationUrl(
					`maket-bridge-${crypto.randomUUID().slice(0, 8)}`,
				),
				MAKET_TENANTS: tenants.join(","),
			},
		}),
		bootstrap: {
			browserPool: {
				async get(): Promise<never> {
					throw new Error("Browser rendering is not used by this test");
				},
				async dispose() {},
			},
		},
		loadEnvironment: false,
	});
	servers.push(server);
	return { server, port: Number(new URL(server.url).port) };
}

describe("stdio bridge of the npm package on a multi-library server", () => {
	it("reaches the tenant MAKET_HOST names, and receives the refusal without it", async () => {
		const tenant = `br-${crypto.randomUUID().slice(0, 8)}`;
		const { port } = await startTenants([tenant]);
		const bridgeDir = folder("maket-pg-bridge-");
		const client = new Client(
			{ name: "bridge-test", version: "1" },
			{ versionNegotiation: { mode: "auto" } },
		);
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [join(ROOT, "node_modules/tsx/dist/cli.mjs"), BRIDGE, "bridge"],
				cwd: ROOT,
				stderr: "pipe",
				env: bridgeEnvironment({
					MAKET_PORT: String(port),
					MAKET_HOST: `${tenant}.localhost`,
					MAKET_DATA_DIR: bridgeDir,
				}),
			}),
		);
		try {
			const { tools } = await client.listTools();
			expect(tools.some((tool) => tool.name === "maket_doc")).toBe(true);
			await client.callTool({
				name: "maket_doc",
				arguments: { action: "new", doc: "Par le pont", format: "A4" },
			});
		} finally {
			await client.close();
		}
		const direct = new Client(
			{ name: "direct", version: "1" },
			{ versionNegotiation: { mode: "auto" } },
		);
		await direct.connect(
			new StreamableHTTPClientTransport(
				new URL("/mcp", `http://${tenant}.localhost:${port}`),
			),
		);
		const listed = (await direct.callTool({
			name: "maket_doc",
			arguments: { action: "list" },
		})) as { content: Array<{ type: string; text?: string }> };
		await direct.close();
		expect(listed.content.map((part) => part.text ?? "").join("")).toContain(
			"Par le pont",
		);

		const unset = folder("maket-pg-bridge-unset-");
		const refused = await runBridgeCommand(
			"bridge",
			bridgeEnvironment({ MAKET_PORT: String(port), MAKET_DATA_DIR: unset }),
			30_000,
		);
		expect(refused.status).not.toBe(0);
		expect(refused.status).toBe(1);
		expect(readFileSync(join(unset, "bridge.log"), "utf-8")).toContain(
			"this address names none",
		);
	}, 60_000);

	it("refuses to serve on PostgreSQL without MAKET_DATA_DIR before writing anything, and starts the server with it", async () => {
		const home = folder("maket-pg-bridge-home-");
		const port = await freePort();
		const url = applicationUrl(
			`maket-bridge-${crypto.randomUUID().slice(0, 8)}`,
		);
		const refused = await runBridgeCommand(
			"bridge",
			bridgeEnvironment({
				HOME: home,
				MAKET_PORT: String(port),
				MAKET_POSTGRES_URL: url,
				MAKET_TENANTS: "essai",
			}),
			30_000,
		);
		expect(refused.status).toBe(1);
		expect(refused.stderr).toContain(
			"MAKET_DATA_DIR is required to start a Maket server on PostgreSQL (MAKET_POSTGRES_URL).",
		);
		expect(readdirSync(home)).toEqual([]);

		const dataDir = folder("maket-pg-bridge-data-");
		const started = await runBridgeCommand(
			"start",
			bridgeEnvironment({
				HOME: home,
				MAKET_PORT: String(port),
				MAKET_POSTGRES_URL: url,
				MAKET_TENANTS: "essai",
				MAKET_DATA_DIR: dataDir,
			}),
			90_000,
		);
		const pidFile = join(dataDir, "server.pid");
		if (existsSync(pidFile))
			pids.push(Number(readFileSync(pidFile, "utf-8").trim()));
		expect(started.status, `${started.stdout}${started.stderr}`).toBe(0);
		expect(readFileSync(join(dataDir, "server.log"), "utf-8")).toContain(
			"[boot] Store: PostgreSQL, tenants essai",
		);
		expect(existsSync(join(home, ".maket"))).toBe(false);
	}, 120_000);
});
