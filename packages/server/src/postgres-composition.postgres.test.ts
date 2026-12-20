import crypto from "node:crypto";
import { once } from "node:events";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCollectionValidator } from "@maket/shared";
import { createDocument, type Store } from "@maket/store";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
	applicationUrl,
	bootstrapClient,
	connectionsOf,
	SERVER_DATABASE,
	testInstance,
} from "../tests/postgres.js";
import { createAppContainer, openLibraryStorage } from "./bootstrap.js";
import { type MaketServer, startMaketServer } from "./server.js";
import { createConfig, libraryConfig } from "./services/config.js";
import type { Documents } from "./services/documents.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const directories: string[] = [];
const servers: MaketServer[] = [];
const browserPool = {
	async get(): Promise<never> {
		throw new Error("Browser rendering is not used by this test");
	},
	async dispose() {},
};

afterEach(async () => {
	for (const server of servers.splice(0)) await server.close().catch(() => {});
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function names() {
	const suffix = crypto.randomUUID().slice(0, 8);
	return { tenant: `t-${suffix}`, application: `maket-test-${suffix}` };
}

function dataDirectory(): string {
	const directory = mkdtempSync(join(tmpdir(), "maket-pg-server-"));
	directories.push(directory);
	return directory;
}

function postgresConfig(
	dataDir: string,
	tenant: string,
	url: string,
): ReturnType<typeof createConfig> {
	return createConfig({
		packageDir: ROOT,
		packaged: true,
		env: {
			MAKET_DATA_DIR: dataDir,
			MAKET_PORT: "0",
			MAKET_BIND_HOST: "127.0.0.1",
			MAKET_POSTGRES_URL: url,
			MAKET_TENANTS: tenant,
		},
	});
}

async function start(dataDir: string, tenant: string, url: string) {
	const server = await startMaketServer({
		config: postgresConfig(dataDir, tenant, url),
		bootstrap: { browserPool },
		loadEnvironment: false,
	});
	servers.push(server);
	return server;
}

/** The address of `tenant` on `server`. */
function tenantUrl(server: MaketServer, tenant: string): string {
	return `http://${tenant}.localhost:${new URL(server.url).port}`;
}

async function mcp(server: MaketServer, tenant?: string) {
	const client = new Client(
		{ name: "maket-postgres-test", version: "1.0.0" },
		{ versionNegotiation: { mode: "auto" } },
	);
	await client.connect(
		new StreamableHTTPClientTransport(
			new URL("/mcp", tenant ? tenantUrl(server, tenant) : server.url),
		),
	);
	return {
		call: async (name: string, args: Record<string, unknown>) =>
			(await client.callTool({ name, arguments: args })) as CallToolResult,
		close: () => client.close(),
	};
}

function textOf(result: CallToolResult): string {
	return result.content
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("");
}

function serverLog(dataDir: string): string {
	return readFileSync(join(dataDir, "server.log"), "utf-8");
}

describe("server composed on PostgreSQL", () => {
	it("serves its tenant from PostgreSQL across a restart and logs the Store without the connection string", async () => {
		const { tenant, application } = names();
		const dataDir = dataDirectory();
		const url = applicationUrl(application);
		const first = await start(dataDir, tenant, url);
		const agent = await mcp(first, tenant);
		const created = await agent.call("maket_doc", {
			action: "new",
			doc: "Affiche",
		});
		expect(created.isError).not.toBe(true);
		await agent.close();
		await first.close();

		const second = await start(dataDir, tenant, url);
		const reader = await mcp(second, tenant);
		const listed = textOf(await reader.call("maket_doc", { action: "list" }));
		expect(listed).toContain("Affiche");
		await reader.close();
		await second.close();

		const log = serverLog(dataDir);
		expect(log).toContain(`[boot] Store: PostgreSQL, tenants ${tenant}`);
		expect(log).toContain(`[tenants] Loaded ${tenant}`);
		expect(log).not.toContain("[boot] Store: SQLite");
		expect(log).not.toContain(url);
		expect(log).not.toContain(testInstance().directory);
		expect(existsSync(join(dataDir, "documents.db"))).toBe(false);
	});

	it("starts on a data directory that does not exist yet and creates it, without any SQLite file", async () => {
		const { tenant, application } = names();
		const dataDir = join(dataDirectory(), "not", "created");
		const server = await start(dataDir, tenant, applicationUrl(application));
		const agent = await mcp(server, tenant);
		expect(
			(await agent.call("maket_doc", { action: "list" })).isError,
		).not.toBe(true);
		await agent.close();
		expect(existsSync(join(dataDir, tenant, "assets"))).toBe(true);
		expect(existsSync(join(dataDir, "assets"))).toBe(false);
		expect(existsSync(join(dataDir, "documents.db"))).toBe(false);
	});

	it("leaves no connection of its pool open once closed", async () => {
		const { tenant, application } = names();
		const server = await start(
			dataDirectory(),
			tenant,
			applicationUrl(application),
		);
		const agent = await mcp(server, tenant);
		await agent.call("maket_doc", { action: "list" });
		await agent.close();
		expect(await connectionsOf(application)).toBeGreaterThan(0);
		await server.close();
		expect(await connectionsOf(application)).toBe(0);
	});

	it("refuses a database without schema and the owner role, leaving no connection open", async () => {
		const { roles } = testInstance();
		const empty = `maket_empty_${crypto.randomUUID().slice(0, 8)}`;
		const bootstrap = await bootstrapClient();
		await bootstrap.query(`CREATE DATABASE ${empty} OWNER ${roles.owner}`);
		await bootstrap.end();
		try {
			const { tenant, application } = names();
			await expect(
				start(dataDirectory(), tenant, applicationUrl(application, empty)),
			).rejects.toThrow(
				"The PostgreSQL schema is at version none, this Store needs version 1; migrate it first.",
			);
			expect(await connectionsOf(application)).toBe(0);

			const owner = applicationUrl(application).replace(
				`${roles.application}@`,
				`${roles.owner}@`,
			);
			await expect(start(dataDirectory(), tenant, owner)).rejects.toThrow(
				`The PostgreSQL role "${roles.owner}" owns tables of the maket schema`,
			);
			expect(await connectionsOf(application)).toBe(0);
		} finally {
			const cleanup = await bootstrapClient();
			await cleanup.query(`DROP DATABASE ${empty}`);
			await cleanup.end();
		}
	});

	it("survives a connection cut while idle in its pool and answers the next request", async () => {
		const { tenant, application } = names();
		const dataDir = dataDirectory();
		const server = await start(dataDir, tenant, applicationUrl(application));
		const agent = await mcp(server, tenant);
		await agent.call("maket_doc", { action: "list" });
		const bootstrap = await bootstrapClient();
		const { rows } = await bootstrap.query<{ cut: boolean }>(
			"SELECT pg_terminate_backend(pid) AS cut FROM pg_stat_activity WHERE application_name = $1 AND state = 'idle'",
			[application],
		);
		await bootstrap.end();
		expect(rows.length).toBeGreaterThan(0);
		await expect
			.poll(() => serverLog(dataDir), { timeout: 5000 })
			.toContain("[store] PostgreSQL idle connection error:");
		const after = await agent.call("maket_doc", { action: "list" });
		expect(after.isError).not.toBe(true);
		await agent.close();
		expect(serverLog(dataDir)).not.toContain(applicationUrl(application));
	});

	it("answers every Gmail entry point that Gmail is not available, without bubble or credential file", async () => {
		const { tenant, application } = names();
		const dataDir = dataDirectory();
		const server = await start(dataDir, tenant, applicationUrl(application));
		const socket = new WebSocket(
			tenantUrl(server, tenant).replace(/^http/, "ws"),
			{ origin: tenantUrl(server, tenant) },
		);
		const messages: { type?: string }[] = [];
		socket.on("message", (payload) =>
			messages.push(JSON.parse(String(payload))),
		);
		await once(socket, "open");
		const agent = await mcp(server, tenant);
		for (const action of [
			"connect",
			"search",
			"read",
			"draft",
			"fetch_attachment",
		]) {
			const result = await agent.call("maket_gmail", { action });
			expect(result.isError).toBe(true);
			expect(textOf(result)).toBe(
				"Gmail is not available on this Maket server. Nothing was done.",
			);
		}
		await agent.close();
		const answer = (method: string, path: string) =>
			new Promise<{ status: number; body: string }>((done, fail) => {
				const call = request(
					`${tenantUrl(server, tenant)}${path}`,
					{ method },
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
				call.end();
			});
		for (const [method, path] of [
			["GET", "/setup/gmail"],
			["POST", "/api/gmail/credentials"],
			["GET", "/api/gmail/auth-url"],
			["GET", "/auth/google/callback?code=c&state=s"],
		] as const) {
			expect(await answer(method, path)).toEqual({
				status: 503,
				body: "Gmail is not available on this Maket server. Nothing was done.",
			});
		}
		socket.close();
		await once(socket, "close");
		expect(messages.some((message) => message.type === "activity")).toBe(false);
		expect(
			readdirSync(dataDir).filter((name) => name.startsWith("google-")),
		).toEqual([]);
	});
});

describe("documents on PostgreSQL", () => {
	async function documentsOf(tenant: string, application: string) {
		const config = postgresConfig(
			dataDirectory(),
			tenant,
			applicationUrl(application),
		);
		const storage = await openLibraryStorage(config, () => {});
		const library = libraryConfig(config, tenant);
		const composedStore = await storage.open(
			tenant,
			createCollectionValidator(),
		);
		const container = createAppContainer({
			config: library,
			composedStore,
			browserPool,
		});
		return {
			documents: container.resolve<Documents>("documents"),
			store: container.resolve<Store>("store"),
			dispose: async () => {
				await container.dispose();
				await storage.close();
			},
		};
	}

	it("keeps in memory the document of the base when a write fails", async () => {
		const { tenant, application } = names();
		const { documents, store, dispose } = await documentsOf(
			tenant,
			application,
		);
		try {
			await store.saveDoc(
				createDocument({
					name: "Note",
					canvas: {
						format: "A4",
						orientation: "portrait",
						w: 210,
						h: 297,
						bg: "#fff",
					},
				}),
			);
			await expect(
				documents.change("Note", (document) => {
					const page = document.pages[0];
					if (page) page.html = "<p>\u0000</p>";
				}),
			).rejects.toThrow("PostgreSQL cannot store the NUL character (U+0000)");
			const inMemory = await documents.resolveOrLoad("Note");
			const stored = await store.loadOne("Note");
			expect(inMemory?.pages).toEqual(stored?.pages);
			expect(inMemory?.meta).toEqual(stored?.meta);
		} finally {
			await dispose();
		}
	});

	it("lets another call read a modification while its write waits for the base, and keeps modifications in turn", async () => {
		const { tenant, application } = names();
		const { documents, store, dispose } = await documentsOf(
			tenant,
			application,
		);
		const { roles, directory, port } = testInstance();
		const locker = new pg.Client({
			host: directory,
			port,
			user: roles.bootstrap,
			database: SERVER_DATABASE,
		});
		await locker.connect();
		try {
			await store.saveDoc(
				createDocument({
					name: "Window",
					canvas: {
						format: "A4",
						orientation: "portrait",
						w: 210,
						h: 297,
						bg: "#fff",
					},
				}),
			);
			await documents.resolveOrLoad("Window");
			await locker.query("BEGIN");
			await locker.query(
				"SELECT 1 FROM maket.documents WHERE tenant_id = $1 AND name = $2 FOR UPDATE",
				[tenant, "Window"],
			);
			const order: string[] = [];
			const first = documents
				.change("Window", (document) => {
					const page = document.pages[0];
					if (page) page.html = "<p>first</p>";
				})
				.then(() => order.push("first"));
			const second = documents
				.change("Window", (document) => {
					const page = document.pages[0];
					if (page) page.html += "<p>second</p>";
				})
				.then(() => order.push("second"));
			await expect
				.poll(
					async () => (await documents.resolveOrLoad("Window"))?.pages[0]?.html,
				)
				.toBe("<p>first</p>");
			expect(
				(await store.loadOne("Window"))?.pages[0]?.html ?? "",
			).not.toContain("first");
			expect(order).toEqual([]);
			await locker.query("COMMIT");
			await Promise.all([first, second]);
			expect(order).toEqual(["first", "second"]);
			expect((await store.loadOne("Window"))?.pages[0]?.html).toBe(
				"<p>first</p><p>second</p>",
			);
		} finally {
			await locker.end();
			await dispose();
		}
	});
});
