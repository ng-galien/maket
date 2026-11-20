import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "./coverage-test";

const ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
	"..",
);
const TSX_CLI = createRequire(import.meta.url).resolve("tsx/cli");
const SERVER_ENTRY = path.join(ROOT, "packages/server/index.ts");
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 5_000;

interface IsolatedServer {
	process: ChildProcess;
	url: string;
}

export const test = base.extend<{
	gatewayBasePath: string;
	documentCacheSize: string;
}>({
	gatewayBasePath: ["", { option: true }],
	documentCacheSize: ["", { option: true }],
	baseURL: async ({ gatewayBasePath, documentCacheSize }, use) => {
		const dataDir = await mkdtemp(path.join(tmpdir(), "maket-playwright-"));
		const server = await startServer(
			dataDir,
			gatewayBasePath,
			documentCacheSize,
		);
		try {
			await use(server.url);
		} finally {
			await stopServer(server.process);
			await rm(dataDir, { recursive: true, force: true });
		}
	},
});

export { expect };

/** Settings are user-level by default, so each isolated server must be pointed
 *  at its own file rather than the developer's real one. */
/** On PostgreSQL, a tenant of its own for each isolated server, and the line
 * its start must log for the composition the run asks for. */
function isolatedStore(): {
	env: Record<string, string>;
	expectedLine: string;
} {
	const url = process.env.MAKET_POSTGRES_URL;
	if (!url) return { env: {}, expectedLine: "[boot] Store: SQLite" };
	const tenant = `e2e-isolated-${randomBytes(6).toString("hex")}`;
	const named = /application_name=[^&]*/.test(url)
		? url.replace(
				/application_name=[^&]*/,
				"application_name=maket-e2e-isolated",
			)
		: `${url}${url.includes("?") ? "&" : "?"}application_name=maket-e2e-isolated`;
	return {
		env: { MAKET_POSTGRES_URL: named, MAKET_TENANT: tenant },
		expectedLine: `[boot] Store: PostgreSQL, tenant ${tenant}`,
	};
}

async function startServer(
	dataDir: string,
	gatewayBasePath: string,
	documentCacheSize: string,
): Promise<IsolatedServer> {
	const store = isolatedStore();
	const child = spawn(process.execPath, [TSX_CLI, SERVER_ENTRY], {
		cwd: ROOT,
		env: {
			...process.env,
			MAKET_PORT: "0",
			MAKET_PUBLIC_DIR:
				process.env.MAKET_PUBLIC_DIR ?? path.join(ROOT, ".e2e-maket/public"),
			MAKET_DATA_DIR: dataDir,
			MAKET_SETTINGS_FILE: path.join(dataDir, "settings.json"),
			MAKET_BASE_PATH: gatewayBasePath,
			...(documentCacheSize
				? { MAKET_DOCUMENT_CACHE_SIZE: documentCacheSize }
				: {}),
			...store.env,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});

	let output = "";
	const listening = new Promise<string>((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(
				new Error(`Timed out waiting for isolated Maket server.\n${output}`),
			);
		}, START_TIMEOUT_MS);
		const capture = (chunk: Buffer) => {
			output += chunk.toString();
			const match = output.match(/HTTP listening on 127\.0\.0\.1:(\d+)/);
			if (!match?.[1]) return;
			clearTimeout(timer);
			if (!output.includes(store.expectedLine)) {
				reject(
					new Error(
						`Isolated Maket server did not log "${store.expectedLine}".\n${output}`,
					),
				);
				return;
			}
			resolve(`http://127.0.0.1:${match[1]}`);
		};
		child.stdout?.on("data", capture);
		child.stderr?.on("data", capture);
		child.once("exit", (code, signal) => {
			clearTimeout(timer);
			reject(
				new Error(
					`Isolated Maket server exited before listening (${signal ?? code}).\n${output}`,
				),
			);
		});
	});

	try {
		return { process: child, url: await listening };
	} catch (error) {
		child.kill("SIGTERM");
		throw error;
	}
}

async function stopServer(child: ChildProcess): Promise<void> {
	if (child.exitCode != null || child.signalCode != null) return;
	child.kill("SIGTERM");
	const exited = once(child, "exit").then(() => undefined);
	const timedOut = new Promise<void>((resolve) => {
		setTimeout(resolve, STOP_TIMEOUT_MS);
	});
	await Promise.race([exited, timedOut]);
	if (child.exitCode == null && child.signalCode == null) {
		child.kill("SIGKILL");
		await once(child, "exit");
	}
}
