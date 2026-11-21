import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { applicationUrl } from "../tests/postgres.js";
import { type MaketServer, startMaketServer } from "./server.js";
import { createConfig } from "./services/config.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const directories: string[] = [];
const servers: MaketServer[] = [];
const clients: Client[] = [];
const browserPool = {
	async get(): Promise<never> {
		throw new Error("Browser rendering is not used by this test");
	},
	async dispose() {},
};

afterEach(async () => {
	for (const client of clients.splice(0)) await client.close().catch(() => {});
	for (const server of servers.splice(0)) await server.close().catch(() => {});
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

async function start(tenants: string[]): Promise<(tenant: string) => string> {
	const dataDir = mkdtempSync(join(tmpdir(), "maket-pg-collections-"));
	directories.push(dataDir);
	const server = await startMaketServer({
		config: createConfig({
			packageDir: ROOT,
			packaged: true,
			env: {
				MAKET_DATA_DIR: dataDir,
				MAKET_PORT: "0",
				MAKET_BIND_HOST: "127.0.0.1",
				MAKET_POSTGRES_URL: applicationUrl(
					`maket-test-${crypto.randomUUID().slice(0, 8)}`,
				),
				MAKET_TENANTS: tenants.join(","),
			},
		}),
		bootstrap: { browserPool },
		loadEnvironment: false,
	});
	servers.push(server);
	const port = new URL(server.url).port;
	return (tenant) => `http://${tenant}.localhost:${port}`;
}

async function mcp(baseUrl: string) {
	const client = new Client(
		{ name: "maket-tenant-collections-test", version: "1.0.0" },
		{ versionNegotiation: { mode: "auto" } },
	);
	await client.connect(
		new StreamableHTTPClientTransport(new URL("/mcp", baseUrl)),
	);
	clients.push(client);
	return async (name: string, args: Record<string, unknown>) =>
		(await client.callTool({ name, arguments: args })) as CallToolResult;
}

function textOf(result: CallToolResult): string {
	return result.content
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("");
}

describe("collection schemas of tenants on PostgreSQL", () => {
	it("compiles the $id of a collection schema in its tenant only", async () => {
		const run = crypto.randomUUID().slice(0, 8);
		const [a, b] = [`a-${run}`, `b-${run}`];
		const url = await start([a, b]);
		const schema = (required: string[]) => ({
			$id: "urn:maket:clients",
			type: "object",
			properties: { name: { type: "string" }, city: { type: "string" } },
			required,
		});
		for (const [tenant, required] of [
			[a, ["name", "city"]],
			[b, ["name"]],
		] as const) {
			const call = await mcp(url(tenant));
			const created = await call("maket_collection", {
				action: "create",
				name: "clients",
				schema: schema([...required]),
			});
			expect(created.isError, textOf(created)).not.toBe(true);
		}
	});
});
