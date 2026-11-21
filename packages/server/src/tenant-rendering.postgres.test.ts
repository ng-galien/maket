import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { Jimp } from "jimp";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { applicationUrl } from "../tests/postgres.js";
import { type MaketServer, startMaketServer } from "./server.js";
import { createBrowserPool } from "./services/browser-pool.js";
import { createConfig } from "./services/config.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const directories: string[] = [];
const servers: MaketServer[] = [];
const clients: Client[] = [];
const browserPool = createBrowserPool();

afterEach(async () => {
	for (const client of clients.splice(0)) await client.close().catch(() => {});
	for (const server of servers.splice(0)) await server.close().catch(() => {});
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

afterAll(async () => {
	await browserPool.dispose();
});

interface Started {
	server: MaketServer;
	url(tenant: string): string;
}

async function start(
	tenants: string[],
	env: Record<string, string> = {},
): Promise<Started> {
	const dataDir = mkdtempSync(join(tmpdir(), "maket-pg-rendering-"));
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
				...env,
			},
		}),
		bootstrap: { browserPool },
		loadEnvironment: false,
	});
	servers.push(server);
	const port = new URL(server.url).port;
	return { server, url: (tenant) => `http://${tenant}.localhost:${port}` };
}

async function mcp(baseUrl: string) {
	const client = new Client(
		{ name: "maket-tenant-rendering-test", version: "1.0.0" },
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

function answer(
	url: string,
	options: { method?: string; body?: string } = {},
): Promise<{ status: number; body: string }> {
	return new Promise((done, fail) => {
		const call = request(
			url,
			{
				method: options.method ?? "GET",
				headers: options.body
					? { "content-type": "application/json" }
					: undefined,
			},
			(response) => {
				let body = "";
				response.setEncoding("utf-8");
				response.on("data", (chunk) => {
					body += chunk;
				});
				response.on("end", () =>
					done({ status: response.statusCode ?? 0, body }),
				);
			},
		);
		call.on("error", fail);
		call.end(options.body);
	});
}

function suffix(): string {
	return crypto.randomUUID().slice(0, 8);
}

describe("rendering of tenants on PostgreSQL", () => {
	it("renders the collection page of each tenant with the schema and the members of its tenant, under the same $id", async () => {
		const run = suffix();
		const [a, b] = [`a-${run}`, `b-${run}`];
		const { url } = await start([a, b]);
		const fields: Record<string, string> = { [a]: "nom", [b]: "name" };
		const people: Record<string, string> = { [a]: "Ada", [b]: "Zoe" };
		const steps = async (tenant: string) => {
			const call = await mcp(url(tenant));
			const field = fields[tenant] as string;
			return [
				() =>
					call("maket_collection", {
						action: "create",
						name: "clients",
						schema: {
							$id: "urn:maket:clients",
							type: "object",
							properties: { [field]: { type: "string" } },
							required: [field],
						},
					}),
				() =>
					call("maket_collection", {
						action: "add_row",
						name: "clients",
						data: { [field]: people[tenant] },
					}),
				() => call("maket_doc", { action: "new", doc: "Fiche", format: "A4" }),
				() =>
					call("maket_html", {
						action: "set",
						doc: "Fiche",
						page: 1,
						html: `<p data-id="who">{{ ${field} }}</p>`,
					}),
				() =>
					call("maket_collection", {
						action: "bind",
						doc: "Fiche",
						page: 1,
						name: "clients",
					}),
			];
		};
		const [stepsA, stepsB] = [await steps(a), await steps(b)];
		for (const [index, stepA] of stepsA.entries()) {
			const doneA = await stepA();
			expect(doneA.isError, doneA.text).toBe(false);
			const doneB = await (stepsB[index] as typeof stepA)();
			expect(doneB.isError, doneB.text).toBe(false);
		}
		const preview = encodeURIComponent(
			JSON.stringify({ clients: { mode: "all" } }),
		);
		for (const [tenant, other] of [
			[a, b],
			[b, a],
		] as const) {
			const printed = await answer(
				`${url(tenant)}/print?name=Fiche&collection_preview=${preview}`,
			);
			expect(printed.status, printed.body).toBe(200);
			expect(printed.body).toContain(people[tenant]);
			expect(printed.body).not.toContain(people[other]);
		}
	});

	it("measures a page of a tenant with the images of its tenant, and not with an image of the same path in another tenant", async () => {
		const run = suffix();
		const [a, b] = [`a-${run}`, `b-${run}`];
		const { url } = await start([a, b]);
		const tall = await new Jimp({
			width: 20,
			height: 2400,
			color: 0x3366ccff,
		}).getBuffer("image/png");
		const sent = await answer(`${url(a)}/api/upload`, {
			method: "POST",
			body: JSON.stringify({
				filename: "tall.png",
				data: tall.toString("base64"),
			}),
		});
		expect(sent.status, sent.body).toBe(200);
		const page = (source: string) =>
			`<div data-id="box" style="width:20mm"><img data-id="tall" src="${source}" alt="tall"></div>`;
		const measure = async (tenant: string, source: string) => {
			const call = await mcp(url(tenant));
			const created = await call("maket_doc", {
				action: "new",
				doc: `Mesure ${source.length}`,
				format: "A4",
			});
			expect(created.isError, created.text).toBe(false);
			const set = await call("maket_html", {
				action: "set",
				doc: `Mesure ${source.length}`,
				page: 1,
				html: page(source),
			});
			expect(set.isError, set.text).toBe(false);
			return set.text;
		};
		// The tall image overflows the A4 page only when the render loads it.
		expect(await measure(a, "/assets/tall.png")).toMatch(/overflow/i);
		expect(await measure(b, "/assets/tall.png")).not.toMatch(/overflow/i);
	}, 60_000);

	it("lets the render of a tenant reach its own host and not the host of another tenant", async () => {
		const run = suffix();
		const [a, b] = [`a-${run}`, `b-${run}`];
		const { url } = await start([a, b]);
		const png = await new Jimp({
			width: 4,
			height: 4,
			color: 0x3366ccff,
		}).getBuffer("image/png");
		const reached: string[] = [];
		const probe = createServer((req, res) => {
			reached.push(`${req.headers.host?.split(":")[0]}${req.url}`);
			res.writeHead(200, { "content-type": "image/png" }).end(png);
		});
		await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
		try {
			const port = (probe.address() as AddressInfo).port;
			const call = await mcp(url(b));
			const created = await call("maket_doc", {
				action: "new",
				doc: "Sonde",
				format: "A4",
			});
			expect(created.isError, created.text).toBe(false);
			const set = await call("maket_html", {
				action: "set",
				doc: "Sonde",
				page: 1,
				html: `<div data-id="box"><img data-id="own" src="http://${b}.localhost:${port}/own.png" alt="own"><img data-id="other" src="http://${a}.localhost:${port}/other.png" alt="other"></div>`,
			});
			expect(set.isError, set.text).toBe(false);
			expect(reached).toContain(`${b}.localhost/own.png`);
			expect(reached).not.toContain(`${a}.localhost/other.png`);
		} finally {
			await new Promise((done) => probe.close(done));
		}
	});
});
