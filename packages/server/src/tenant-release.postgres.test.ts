import crypto from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, expect, it, vi } from "vitest";
import { applicationUrl } from "../tests/postgres.js";
import { type MaketServer, startMaketServer } from "./server.js";
import { createConfig } from "./services/config.js";

const optimizing = vi.hoisted(() => ({
	gate: null as Promise<void> | null,
	started: 0,
}));

vi.mock("jimp", async () => {
	const actual = await vi.importActual<typeof import("jimp")>("jimp");
	const Jimp = new Proxy(actual.Jimp, {
		get(target, name, receiver) {
			if (name !== "read") return Reflect.get(target, name, receiver);
			return async (...args: Parameters<typeof actual.Jimp.read>) => {
				optimizing.started += 1;
				if (optimizing.gate) await optimizing.gate;
				return await target.read(...args);
			};
		},
	});
	return { ...actual, Jimp };
});

const ROOT = resolve(import.meta.dirname, "../../..");
const directories: string[] = [];
const servers: MaketServer[] = [];

afterEach(async () => {
	for (const server of servers.splice(0)) await server.close().catch(() => {});
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function post(url: string, body: string): Promise<number> {
	return new Promise((done, fail) => {
		const call = request(
			url,
			{ method: "POST", headers: { "content-type": "application/json" } },
			(response) => {
				response.resume();
				response.on("end", () => done(response.statusCode ?? 0));
			},
		);
		call.on("error", fail);
		call.end(body);
	});
}

it("keeps a tenant in memory while the optimization of its upload runs, and writes the image in its folder", async () => {
	const run = crypto.randomUUID().slice(0, 8);
	const [a, b] = [`up-a-${run}`, `up-b-${run}`];
	const dataDir = mkdtempSync(join(tmpdir(), "maket-pg-release-"));
	directories.push(dataDir);
	const server = await startMaketServer({
		config: createConfig({
			packageDir: ROOT,
			packaged: true,
			env: {
				MAKET_DATA_DIR: dataDir,
				MAKET_PORT: "0",
				MAKET_BIND_HOST: "127.0.0.1",
				MAKET_POSTGRES_URL: applicationUrl(`maket-release-${run}`),
				MAKET_TENANTS: `${a},${b}`,
				MAKET_TENANT_CACHE_SIZE: "1",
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
	const port = new URL(server.url).port;
	const { Jimp } = await vi.importActual<typeof import("jimp")>("jimp");
	const png = await new Jimp({
		width: 64,
		height: 64,
		color: 0x336699ff,
	}).getBuffer("image/png");
	let open: () => void = () => {};
	optimizing.gate = new Promise<void>((done) => {
		open = done;
	});
	expect(
		await post(
			`http://${a}.localhost:${port}/api/upload`,
			JSON.stringify({ filename: "held.png", data: png.toString("base64") }),
		),
	).toBe(200);
	await expect.poll(() => optimizing.started).toBeGreaterThan(0);

	const client = new Client(
		{ name: "release-test", version: "1" },
		{ versionNegotiation: { mode: "auto" } },
	);
	await client.connect(
		new StreamableHTTPClientTransport(
			new URL("/mcp", `http://${b}.localhost:${port}`),
		),
	);
	await client.callTool({ name: "maket_doc", arguments: { action: "list" } });
	expect(server.tenants()).toContain(a);

	open();
	optimizing.gate = null;
	await expect
		.poll(() =>
			existsSync(join(dataDir, a, "assets", "thumbs", "held.png.thumb.jpg")),
		)
		.toBe(true);
	expect(existsSync(join(dataDir, "assets"))).toBe(false);
	expect(
		existsSync(join(dataDir, b, "assets"))
			? readdirSync(join(dataDir, b, "assets")).filter(
					(file) => file !== "thumbs",
				)
			: [],
	).toEqual([]);
	await client.callTool({ name: "maket_doc", arguments: { action: "list" } });
	await expect.poll(() => server.tenants()).not.toContain(a);
	await client.close();
});
