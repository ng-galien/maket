import crypto from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Store } from "@maket/store";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { Jimp } from "jimp";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
	applicationUrl,
	bootstrapClient,
	SERVER_DATABASE,
	testInstance,
} from "../tests/postgres.js";
import { type MaketServer, startMaketServer } from "./server.js";
import { createConfig } from "./services/config.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const directories: string[] = [];
const servers: MaketServer[] = [];
const clients: Array<{ close(): Promise<void> }> = [];
const sockets: WebSocket[] = [];
const browserPool = {
	async get(): Promise<never> {
		throw new Error("Browser rendering is not used by this test");
	},
	async dispose() {},
};

afterEach(async () => {
	for (const socket of sockets.splice(0)) socket.terminate();
	for (const client of clients.splice(0)) await client.close().catch(() => {});
	for (const server of servers.splice(0)) await server.close().catch(() => {});
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function suffix(): string {
	return crypto.randomUUID().slice(0, 8);
}

function tenantNames(count: number): string[] {
	const run = suffix();
	return Array.from({ length: count }, (_, index) => `t${index}-${run}`);
}

interface Started {
	server: MaketServer;
	dataDir: string;
	application: string;
	url(tenant: string): string;
}

async function start(
	tenants: string[],
	options: {
		env?: Record<string, string>;
		wrapLibraryStore?: (tenant: string | null, store: Store) => Store;
		dataDir?: string;
		application?: string;
	} = {},
): Promise<Started> {
	const dataDir =
		options.dataDir ?? mkdtempSync(join(tmpdir(), "maket-pg-tenants-"));
	if (!options.dataDir) directories.push(dataDir);
	const application = options.application ?? `maket-test-${suffix()}`;
	const server = await startMaketServer({
		config: createConfig({
			packageDir: ROOT,
			packaged: true,
			env: {
				MAKET_DATA_DIR: dataDir,
				MAKET_PORT: "0",
				MAKET_BIND_HOST: "127.0.0.1",
				MAKET_POSTGRES_URL: applicationUrl(application),
				MAKET_TENANTS: tenants.join(","),
				...options.env,
			},
		}),
		bootstrap: { browserPool, wrapLibraryStore: options.wrapLibraryStore },
		loadEnvironment: false,
	});
	servers.push(server);
	const port = new URL(server.url).port;
	return {
		server,
		dataDir,
		application,
		url: (tenant) => `http://${tenant}.localhost:${port}`,
	};
}

async function mcp(baseUrl: string) {
	const client = new Client(
		{ name: "maket-tenants-test", version: "1.0.0" },
		{ versionNegotiation: { mode: "auto" } },
	);
	await client.connect(
		new StreamableHTTPClientTransport(new URL("/mcp", baseUrl)),
	);
	clients.push(client);
	return {
		call: async (name: string, args: Record<string, unknown>) =>
			(await client.callTool({ name, arguments: args })) as CallToolResult,
	};
}

function textOf(result: CallToolResult): string {
	return result.content
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("");
}

async function newDocument(
	agent: Awaited<ReturnType<typeof mcp>>,
	doc: string,
): Promise<void> {
	const created = await agent.call("maket_doc", {
		action: "new",
		doc,
		format: "A4",
	});
	expect(created.isError, textOf(created)).not.toBe(true);
}

function answer(
	url: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
	} = {},
): Promise<{ status: number; body: string }> {
	return new Promise((done, fail) => {
		const call = request(
			url,
			{ method: options.method ?? "GET", headers: options.headers },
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

async function upload(baseUrl: string, filename: string): Promise<void> {
	const png = await new Jimp({
		width: 8,
		height: 8,
		color: 0x3366ccff,
	}).getBuffer("image/png");
	const sent = await answer(`${baseUrl}/api/upload`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ filename, data: png.toString("base64") }),
	});
	expect(sent.status, sent.body).toBe(200);
}

async function window(baseUrl: string) {
	const socket = new WebSocket(baseUrl.replace(/^http/, "ws"), {
		origin: baseUrl,
	});
	sockets.push(socket);
	const messages: Array<{ type?: string; [key: string]: unknown }> = [];
	socket.on("message", (payload) => messages.push(JSON.parse(String(payload))));
	await once(socket, "open");
	await expect.poll(() => messages.some((m) => m.type === "state")).toBe(true);
	return { socket, messages };
}

const NO_TENANT = (port: string) =>
	`This Maket server serves each library at http://<tenant>.localhost:${port}/; this address names none.`;

describe("tenants of one server on PostgreSQL", () => {
	it("serves each tenant at its host and refuses an address without tenant or of an unknown tenant, by every entry", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const { server, url } = await start([a, b]);
		const port = new URL(server.url).port;
		const agent = await mcp(url(a));
		expect(
			(await agent.call("maket_doc", { action: "list" })).isError,
		).not.toBe(true);
		await newDocument(agent, "Affiche");

		expect(await answer(`http://127.0.0.1:${port}/`)).toEqual({
			status: 404,
			body: NO_TENANT(port),
		});
		expect(await answer(`http://inconnu.localhost:${port}/`)).toEqual({
			status: 404,
			body: 'No library named "inconnu" on this Maket server.',
		});
		for (const base of [
			`http://127.0.0.1:${port}`,
			`http://inconnu.localhost:${port}`,
		]) {
			const client = new Client(
				{ name: "refused", version: "1" },
				{ versionNegotiation: { mode: "auto" } },
			);
			await expect(
				client.connect(
					new StreamableHTTPClientTransport(new URL("/mcp", base)),
				),
			).rejects.toThrow(
				base.includes("inconnu")
					? 'No library named "inconnu" on this Maket server.'
					: NO_TENANT(port),
			);
			const posted = await answer(`${base}/mcp`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: "{}",
			});
			expect(posted.status).toBe(404);
			const socket = new WebSocket(base.replace(/^http/, "ws"), {
				origin: base,
			});
			socket.on("error", () => {});
			const [, response] = (await once(socket, "unexpected-response")) as [
				unknown,
				{ statusCode?: number },
			];
			expect(response.statusCode).toBe(404);
			socket.terminate();
		}
		const crossed = await answer(`${url(a)}/api/chartes`, {
			headers: { origin: url(b) },
		});
		expect(crossed.status).toBe(403);
		const own = await answer(`${url(a)}/api/chartes`, {
			headers: { origin: url(a) },
		});
		expect(own.status).toBe(200);
	});

	it("keeps a document of one tenant out of the MCP of the other", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const { url } = await start([a, b]);
		const agentA = await mcp(url(a));
		const agentB = await mcp(url(b));
		await newDocument(agentA, "Seulement A");
		expect(
			textOf(await agentA.call("maket_doc", { action: "list" })),
		).toContain("Seulement A");
		expect(
			textOf(await agentB.call("maket_doc", { action: "list" })),
		).not.toContain("Seulement A");
		const lookup = await agentB.call("maket_doc", {
			action: "lookup",
			doc: "Seulement A",
		});
		expect(lookup.isError).toBe(true);
	});

	it("keeps the content of documents of the same name in two tenants, read by MCP and in the base", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const { url } = await start([a, b]);
		const agentA = await mcp(url(a));
		const agentB = await mcp(url(b));
		await newDocument(agentA, "Affiche");
		await newDocument(agentB, "Affiche");
		await agentA.call("maket_doc", {
			action: "meta",
			doc: "Affiche",
			category: "note-de-a",
		});
		await agentB.call("maket_doc", {
			action: "meta",
			doc: "Affiche",
			category: "note-de-b",
		});
		const readA = textOf(await agentA.call("maket_doc", { action: "list" }));
		expect(readA).toContain("note-de-a");
		expect(readA).not.toContain("note-de-b");
		{
			const database = new (await import("pg")).default.Client({
				host: testInstance().directory,
				port: testInstance().port,
				user: testInstance().roles.bootstrap,
				database: SERVER_DATABASE,
			});
			await database.connect();
			const { rows } = await database.query<{
				tenant_id: string;
				category: string;
			}>(
				"SELECT tenant_id, category FROM maket.documents WHERE name = 'Affiche' AND tenant_id = ANY($1)",
				[[a, b]],
			);
			await database.end();
			expect(
				Object.fromEntries(rows.map((row) => [row.tenant_id, row.category])),
			).toEqual({ [a]: "note-de-a", [b]: "note-de-b" });
		}
	});

	it("sends a modification and its activity bubble only to the windows of its tenant", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const { url } = await start([a, b]);
		const agentA = await mcp(url(a));
		await newDocument(agentA, "Diffusion");
		const windowA = await window(url(a));
		const windowB = await window(url(b));
		const seenB = windowB.messages.length;
		const changed = await agentA.call("maket_doc", {
			action: "meta",
			doc: "Diffusion",
			designNotes: "modifiée",
		});
		expect(changed.isError).not.toBe(true);
		await expect
			.poll(() => windowA.messages.some((m) => m.type === "activity"))
			.toBe(true);
		await new Promise((done) => setTimeout(done, 300));
		expect(windowB.messages.slice(seenB)).toEqual([]);
	});

	it("lets a modification of one tenant finish while an import of another waits for the base", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		let release: (() => void) | null = null;
		const held = new Promise<void>((done) => {
			release = done;
		});
		let holding = false;
		const { url, dataDir } = await start([a, b], {
			wrapLibraryStore: (tenant, store) =>
				tenant !== a
					? store
					: new Proxy(store, {
							get(target, name, receiver) {
								const value = Reflect.get(target, name, receiver);
								if (
									holding &&
									(name === "saveDoc" || name === "saveDocs") &&
									typeof value === "function"
								)
									return async (...args: unknown[]) => {
										await held;
										return value.apply(target, args);
									};
								return value;
							},
						}),
		});
		const agentA = await mcp(url(a));
		const agentB = await mcp(url(b));
		await newDocument(agentA, "Source");
		const exported = await agentA.call("maket_doc", {
			action: "export",
			doc: "Source",
			output: "source.maket",
		});
		expect(textOf(exported)).toContain("exports/source.maket");
		expect(existsSync(join(dataDir, a, "exports", "source.maket"))).toBe(true);
		holding = true;
		let imported = false;
		const importing = agentA
			.call("maket_doc", { action: "import", input: "source.maket" })
			.then((result) => {
				imported = true;
				return result;
			});
		await new Promise((done) => setTimeout(done, 300));
		await newDocument(agentB, "Pendant l'import");
		expect(imported).toBe(false);
		(release as unknown as () => void)();
		const result = await importing;
		expect(result.isError, textOf(result)).not.toBe(true);
		expect(textOf(result)).toContain("Imported from exports/source.maket");
	});

	it("refuses, for one tenant, the files of another by every entry that takes a path or a file name", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const { url, dataDir } = await start([a, b]);
		const agentA = await mcp(url(a));
		const agentB = await mcp(url(b));
		await upload(url(a), "logo-a.png");
		await newDocument(agentA, "Doc A");
		await agentA.call("maket_charte", {
			action: "set",
			name: "Marque A",
			tokens: { color: { primary: "#336699" } },
		});
		await agentA.call("maket_doc", {
			action: "export",
			doc: "Doc A",
			output: "doc-a.maket",
		});
		await newDocument(agentB, "Doc B");
		for (const path of [
			"/assets/logo-a.png",
			"/assets/thumb/logo-a.png",
			"/assets/preview/logo-a.png",
			"/api/thumb?name=Doc%20A&page=1",
			"/api/export-pdf?name=Doc%20A",
			"/api/export-maket?name=Doc%20A",
			"/print?name=Doc%20A",
			"/api/charte/Marque%20A",
		]) {
			const got = await answer(`${url(b)}${path}`);
			expect(got.status, `${path} ${got.body}`).toBeGreaterThanOrEqual(400);
			expect(got.body).not.toContain("336699");
		}
		const view = await agentB.call("maket_image", {
			action: "view",
			filename: "logo-a.png",
		});
		expect(view.isError).toBe(true);
		const reader = await agentB.call("maket_reader", {
			doc: "Doc B",
			page: 1,
			file: "logo-a.png",
		});
		expect(reader.isError).toBe(true);
		const missing = await agentB.call("maket_doc", {
			action: "import",
			input: "doc-a.maket",
		});
		expect(missing.isError).toBe(true);
		expect(textOf(missing)).not.toContain(dataDir);
		for (const input of [
			`../${a}/exports/doc-a.maket`,
			join(dataDir, a, "exports", "doc-a.maket"),
		]) {
			const refused = await agentB.call("maket_doc", {
				action: "import",
				input,
			});
			expect(textOf(refused)).toBe(
				"On this Maket server, input names a .maket file of this library's exports, for example affiche.maket, or a bundle uploaded in the Maket application; paths of the server machine are refused.",
			);
		}
		const image = await agentB.call("maket_image", {
			action: "import",
			path: join(dataDir, a, "assets", "logo-a.png"),
		});
		expect(textOf(image)).toBe(
			"On this Maket server, an image comes from a URL (url=) or from an upload in the Maket application, then filename= registers it; paths of the server machine are refused.",
		);
		const outside = await agentB.call("maket_doc", {
			action: "export",
			doc: "Doc B",
			output: join(dataDir, a, "exports", "stolen.maket"),
		});
		expect(textOf(outside)).toBe(
			"On this Maket server, output names a file of this library's exports, for example affiche.maket; paths of the server machine are refused.",
		);
		expect(existsSync(join(dataDir, a, "exports", "stolen.maket"))).toBe(false);
	});

	it("refuses in one tenant a proof of reading issued in another", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const { url } = await start([a, b]);
		const agentA = await mcp(url(a));
		const agentB = await mcp(url(b));
		await upload(url(a), "same.png");
		await upload(url(b), "same.png");
		const viewed = textOf(
			await agentA.call("maket_image", {
				action: "view",
				filename: "same.png",
			}),
		);
		const token = /context_token: (\S+)/.exec(viewed)?.[1];
		expect(token).toBeTruthy();
		const refused = await agentB.call("maket_image", {
			action: "meta",
			filename: "same.png",
			context_token: token,
			title: "volé",
		});
		expect(refused.isError).toBe(true);
		const accepted = await agentA.call("maket_image", {
			action: "meta",
			filename: "same.png",
			context_token: token,
			title: "lu",
		});
		expect(accepted.isError, textOf(accepted)).not.toBe(true);

		for (const agent of [agentA, agentB])
			await agent.call("maket_charte", {
				action: "set",
				name: "Marque",
				tokens: { color: { primary: "#112233" } },
			});
		const charteA = textOf(
			await agentA.call("maket_charte", { action: "view", name: "Marque" }),
		);
		const charteToken = /context_token: (\S+)/.exec(charteA)?.[1];
		expect(charteToken).toBeTruthy();
		await agentB.call("maket_doc", {
			action: "new",
			doc: "Avec charte",
			format: "A4",
			charte: "Marque",
		});
		const html = await agentB.call("maket_html", {
			action: "set",
			doc: "Avec charte",
			page: 1,
			html: '<main data-id="page"><h1 data-id="t">Titre</h1></main>',
			context_token: charteToken,
		});
		expect(html.isError).toBe(true);
		expect(textOf(html)).toMatch(/token/i);
	});

	it("registers an uploaded image in its tenant only", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const { url, dataDir } = await start([a, b]);
		const agentA = await mcp(url(a));
		const agentB = await mcp(url(b));
		await upload(url(a), "photo.png");
		const registered = await agentA.call("maket_image", {
			action: "import",
			filename: "photo.png",
		});
		expect(registered.isError, textOf(registered)).not.toBe(true);
		expect(existsSync(join(dataDir, a, "assets", "photo.png"))).toBe(true);
		expect(existsSync(join(dataDir, b, "assets", "photo.png"))).toBe(false);
		expect(existsSync(join(dataDir, "assets"))).toBe(false);
		expect(
			textOf(await agentB.call("maket_image", { action: "list" })),
		).not.toContain("photo.png");
	});

	it("keeps the settings of each tenant in its folder", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const { url, dataDir } = await start([a, b]);
		const windowA = await window(url(a));
		const windowB = await window(url(b));
		windowA.socket.send(
			JSON.stringify({ type: "settings_set", settings: { themeMode: "dark" } }),
		);
		await expect
			.poll(() =>
				existsSync(join(dataDir, a, "settings.json"))
					? JSON.parse(readFileSync(join(dataDir, a, "settings.json"), "utf-8"))
							.themeMode
					: null,
			)
			.toBe("dark");
		expect(existsSync(join(dataDir, b, "settings.json"))).toBe(false);
		expect(existsSync(join(dataDir, "settings.json"))).toBe(false);
		const settingsB = windowB.messages.filter((m) => m.type === "settings");
		expect(settingsB).toHaveLength(1);
	});

	it("releases the least recently used tenants beyond the bound, keeps those a window holds, and loads them again with their data", async () => {
		const [a, b, c] = tenantNames(3) as [string, string, string];
		const { server, url } = await start([a, b, c], {
			env: { MAKET_TENANT_CACHE_SIZE: "2" },
		});
		const agentA = await mcp(url(a));
		await newDocument(agentA, "Gardé");
		await (await mcp(url(b))).call("maket_doc", { action: "list" });
		await (await mcp(url(c))).call("maket_doc", { action: "list" });
		await expect.poll(() => server.tenants()).not.toContain(a);
		expect(server.tenants()).toEqual(expect.arrayContaining([b, c]));
		const again = await mcp(url(a));
		expect(textOf(await again.call("maket_doc", { action: "list" }))).toContain(
			"Gardé",
		);

		const held = await window(url(b));
		await (await mcp(url(c))).call("maket_doc", { action: "list" });
		await (await mcp(url(a))).call("maket_doc", { action: "list" });
		expect(server.tenants()).toContain(b);
		held.socket.close();
	});

	it("reads no table of any library at startup", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const seed = await start([a, b]);
		await newDocument(await mcp(seed.url(a)), "Avant");
		await newDocument(await mcp(seed.url(b)), "Avant");
		await seed.server.close();
		servers.splice(servers.indexOf(seed.server), 1);
		const { roles, directory } = testInstance();
		const application = `maket-boot-${suffix()}`;
		const bootstrap = await bootstrapClient();
		await bootstrap.query(
			`ALTER ROLE ${roles.application} IN DATABASE ${SERVER_DATABASE} SET log_statement = 'all'`,
		);
		try {
			const log = join(directory, "server.log");
			const before = readFileSync(log, "utf-8").length;
			const { server } = await start([a, b], {
				dataDir: seed.dataDir,
				application,
			});
			await new Promise((done) => setTimeout(done, 300));
			const statements = readFileSync(log, "utf-8")
				.slice(before)
				.split("\n")
				.filter((line) => line.includes(`${application}:`))
				.filter((line) => /statement:/.test(line));
			expect(statements.length).toBeGreaterThan(0);
			const library = statements.filter((line) =>
				/maket\.(documents|pages|chartes|assets|collections|collection_rows|collection_cursors|document_states|document_state_revisions|structured_workspaces|structured_workspace_items|structured_workspace_sequences|annotations)\b/.test(
					line,
				),
			);
			expect(library).toEqual([]);
			expect(server.tenants()).toEqual([]);
		} finally {
			await bootstrap.query(
				`ALTER ROLE ${roles.application} IN DATABASE ${SERVER_DATABASE} RESET log_statement`,
			);
			await bootstrap.end();
		}
	});
});

/** The Store of `tenant` whose calls wait `delayMs` while `slow()` holds. */
function slowStore(
	tenant: string,
	slow: () => boolean,
	delayMs: number,
): (name: string | null, store: Store) => Store {
	return (name, store) =>
		name !== tenant
			? store
			: new Proxy(store, {
					get(target, key, receiver) {
						const value = Reflect.get(target, key, receiver);
						if (typeof value !== "function" || key === "close") return value;
						return async (...args: unknown[]) => {
							if (slow())
								await new Promise((done) => setTimeout(done, delayMs));
							return value.apply(target, args);
						};
					},
				});
}

describe("release of a tenant on PostgreSQL", () => {
	it("writes a command a window sent just before closing before its tenant is released", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		let slow = false;
		const { server, url } = await start([a, b], {
			env: { MAKET_TENANT_CACHE_SIZE: "1" },
			wrapLibraryStore: slowStore(a, () => slow, 400),
		});
		await newDocument(await mcp(url(a)), "Avant");
		await window(url(b));
		await expect.poll(() => server.tenants()).not.toContain(a);
		const { socket } = await window(url(a));
		slow = true;
		socket.send(
			JSON.stringify({
				type: "rename_document",
				name: "Avant",
				newName: "Apres",
			}),
		);
		socket.close();
		await expect
			.poll(() => server.tenants(), { timeout: 10_000 })
			.not.toContain(a);
		slow = false;
		const listed = textOf(
			await (await mcp(url(a))).call("maket_doc", { action: "list" }),
		);
		expect(listed).toContain("Apres");
		expect(listed).not.toContain("Avant");
	});

	it("ends the hold of a window closed while its tenant is being built", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		const { server, url } = await start([a, b], {
			env: { MAKET_TENANT_CACHE_SIZE: "1" },
		});
		const socket = new WebSocket(url(a).replace(/^http/, "ws"), {
			origin: url(a),
		});
		sockets.push(socket);
		socket.once("open", () => socket.terminate());
		await once(socket, "close");
		await expect.poll(() => server.tenants()).toContain(a);
		const agent = await mcp(url(b));
		await agent.call("maket_doc", { action: "list" });
		await agent.call("maket_doc", { action: "list" });
		await expect.poll(() => server.tenants()).toEqual([b]);
	});

	it("writes a request whose client left before the answer before its tenant is released", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		let slow = false;
		const { server, url } = await start([a, b], {
			env: { MAKET_TENANT_CACHE_SIZE: "1" },
			wrapLibraryStore: slowStore(a, () => slow, 600),
		});
		await newDocument(await mcp(url(a)), "Ouverture");
		slow = true;
		const left = new AbortController();
		const call = fetch(`${url(a)}/mcp`, {
			method: "POST",
			signal: left.signal,
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2025-06-18",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "maket_doc",
					arguments: { action: "new", doc: "Partie trop tot", format: "A4" },
				},
			}),
		}).catch(() => null);
		await new Promise((done) => setTimeout(done, 150));
		left.abort();
		await call;
		const agentB = await mcp(url(b));
		await agentB.call("maket_doc", { action: "list" });
		expect(server.tenants()).toContain(a);
		await expect
			.poll(
				async () => {
					await agentB.call("maket_doc", { action: "list" });
					return server.tenants();
				},
				{ timeout: 20_000, interval: 500 },
			)
			.not.toContain(a);
		slow = false;
		expect(
			textOf(await (await mcp(url(a))).call("maket_doc", { action: "list" })),
		).toContain("Partie trop tot");
	});

	it("writes an HTTP bundle import whose client left before the answer before its tenant is released", async () => {
		const [a, b] = tenantNames(2) as [string, string];
		let slow = false;
		const { server, url } = await start([a, b], {
			env: { MAKET_TENANT_CACHE_SIZE: "1" },
			wrapLibraryStore: slowStore(a, () => slow, 600),
		});
		await newDocument(await mcp(url(b)), "Partie");
		const bundle = Buffer.from(
			await (
				await fetch(`${url(b)}/api/export-maket?name=Partie`)
			).arrayBuffer(),
		);
		await (await mcp(url(a))).call("maket_doc", { action: "list" });
		slow = true;
		const left = new AbortController();
		const sent = fetch(`${url(a)}/api/import-maket`, {
			method: "POST",
			signal: left.signal,
			headers: { "content-type": "application/octet-stream" },
			body: bundle,
		}).catch(() => null);
		await new Promise((done) => setTimeout(done, 150));
		left.abort();
		await sent;
		const agentB = await mcp(url(b));
		await agentB.call("maket_doc", { action: "list" });
		expect(server.tenants()).toContain(a);
		await expect
			.poll(
				async () => {
					await agentB.call("maket_doc", { action: "list" });
					return server.tenants();
				},
				{ timeout: 20_000, interval: 500 },
			)
			.not.toContain(a);
		slow = false;
		expect(
			textOf(await (await mcp(url(a))).call("maket_doc", { action: "list" })),
		).toContain("Partie");
	});
});
