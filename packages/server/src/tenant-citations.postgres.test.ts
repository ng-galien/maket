import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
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

/** A server whose tenants stay in memory one at a time: each use of another
 * tenant builds it again, with a validator that has compiled nothing. */
async function start(tenants: string[]) {
	const dataDir = mkdtempSync(join(tmpdir(), "maket-pg-citations-"));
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
				MAKET_TENANT_CACHE_SIZE: "1",
			},
		}),
		bootstrap: { browserPool },
		loadEnvironment: false,
	});
	servers.push(server);
	const port = new URL(server.url).port;
	return {
		server,
		url: (tenant: string) => `http://${tenant}.localhost:${port}`,
	};
}

async function mcp(baseUrl: string) {
	const client = new Client(
		{ name: "maket-tenant-citations-test", version: "1.0.0" },
		{ versionNegotiation: { mode: "auto" } },
	);
	await client.connect(
		new StreamableHTTPClientTransport(new URL("/mcp", baseUrl)),
	);
	clients.push(client);
	return async (name: string, args: Record<string, unknown>) => {
		const result = (await client.callTool({
			name,
			arguments: args,
		})) as CallToolResult;
		const text = result.content
			.map((part) => (part.type === "text" ? part.text : ""))
			.join("");
		return { isError: result.isError === true, text };
	};
}

function get(url: string): Promise<{ status: number; body: string }> {
	return new Promise((done, fail) => {
		request(url, (response) => {
			let body = "";
			response.setEncoding("utf-8");
			response.on("data", (chunk) => {
				body += chunk;
			});
			response.on("end", () =>
				done({ status: response.statusCode ?? 0, body }),
			);
		})
			.on("error", fail)
			.end();
	});
}

const people = (field: string) => ({
	$id: "urn:maket:people",
	type: "object",
	properties: { [field]: { type: "string" } },
	required: [field],
});
const guests = {
	type: "object",
	properties: { nom: { type: "string" }, name: { type: "string" } },
	allOf: [{ $ref: "urn:maket:people" }],
};

async function library(
	call: Awaited<ReturnType<typeof mcp>>,
	field: string,
): Promise<void> {
	for (const [name, schema] of [
		["people", people(field)],
		["guests", guests],
	] as const) {
		const created = await call("maket_collection", {
			action: "create",
			name,
			schema,
		});
		expect(created.isError, created.text).toBe(false);
	}
}

describe("collections that cite another one on PostgreSQL", () => {
	it("adds a row and prints a page of a citing collection as the first operations of a tenant just loaded", async () => {
		const run = crypto.randomUUID().slice(0, 8);
		const [a, b] = [`a-${run}`, `b-${run}`];
		const { server, url } = await start([a, b]);
		const inA = await mcp(url(a));
		await library(inA, "nom");
		await inA("maket_doc", { action: "new", doc: "Fiche", format: "A4" });
		await inA("maket_html", {
			action: "set",
			doc: "Fiche",
			page: 1,
			html: '<main data-id="m"><h1 data-id="t">{{ nom }}</h1></main>',
		});
		await inA("maket_collection", {
			action: "bind",
			name: "guests",
			doc: "Fiche",
			page: 1,
		});
		const reload = async () => {
			await (await mcp(url(b)))("maket_doc", { action: "list" });
			await expect.poll(() => server.tenants()).not.toContain(a);
		};
		await reload();
		const added = await (await mcp(url(a)))("maket_collection", {
			action: "add_row",
			name: "guests",
			data: { nom: "Ada" },
		});
		expect(added.isError, added.text).toBe(false);
		await reload();
		const printed = await get(
			`${url(a)}/print?name=Fiche&auto_print=false&collection_preview=${encodeURIComponent('{"guests":{"mode":"all"}}')}`,
		);
		expect(printed.status, printed.body).toBe(200);
		expect(printed.body).toContain("Ada");
	});

	it("resolves a citation in each tenant to the schema of its own tenant", async () => {
		const run = crypto.randomUUID().slice(0, 8);
		const [a, b] = [`a-${run}`, `b-${run}`];
		const { url } = await start([a, b]);
		await library(await mcp(url(a)), "nom");
		await library(await mcp(url(b)), "name");
		const row = async (tenant: string, data: Record<string, unknown>) =>
			await (await mcp(url(tenant)))("maket_collection", {
				action: "add_row",
				name: "guests",
				data,
			});
		expect((await row(a, { nom: "Ada" })).isError).toBe(false);
		expect((await row(b, { name: "Zoe" })).isError).toBe(false);
		expect((await row(a, { name: "Zoe" })).isError).toBe(true);
		expect((await row(b, { nom: "Ada" })).isError).toBe(true);
	});
});
