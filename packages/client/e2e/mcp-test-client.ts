import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";

export class McpTestClient {
	private constructor(
		private readonly client: Client,
		private readonly baseURL: string,
		private readonly libraryDir: string | undefined,
	) {}

	static async connect(
		baseURL = "http://localhost:3399",
		libraryDir?: string,
	): Promise<McpTestClient> {
		const client = new Client(
			{ name: "maket-playwright", version: "1.0.0" },
			{ versionNegotiation: { mode: "auto" } },
		);
		await client.connect(
			new StreamableHTTPClientTransport(new URL("/mcp", baseURL)),
		);
		return new McpTestClient(client, baseURL, libraryDir);
	}

	async call(
		name: string,
		args: Record<string, unknown>,
	): Promise<CallToolResult> {
		const result = (await this.client.callTool({
			name,
			arguments: args,
		})) as CallToolResult;
		if (result.isError) {
			throw new Error(`${name} failed: ${resultText(result)}`);
		}
		return result;
	}

	/** Register an image file of this machine in the library: by path= on
	 *  SQLite; on PostgreSQL, which refuses paths, by an upload then filename=. */
	async importImage(
		file: string,
		args: Record<string, unknown> & { filename?: string },
	): Promise<CallToolResult> {
		if (!process.env.MAKET_POSTGRES_URL)
			return this.call("maket_image", {
				action: "import",
				path: file,
				...args,
			});
		const filename = (args.filename ?? basename(file)).replace(
			/[^a-zA-Z0-9._-]/g,
			"_",
		);
		const response = await fetch(new URL("/api/upload", this.baseURL), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				filename,
				data: (await readFile(file)).toString("base64"),
			}),
		});
		if (!response.ok)
			throw new Error(`Upload of ${filename} failed: ${await response.text()}`);
		return this.call("maket_image", { action: "import", ...args, filename });
	}

	/** The file an answer names: exports/<file> of the library on
	 *  PostgreSQL, an absolute path on SQLite. */
	answeredFile(answered: string | undefined): string | undefined {
		if (!answered?.startsWith("exports/") || !this.libraryDir) return answered;
		return join(this.libraryDir, answered);
	}

	async callJson<T>(name: string, args: Record<string, unknown>): Promise<T> {
		return JSON.parse(resultText(await this.call(name, args))) as T;
	}

	async callError(
		name: string,
		args: Record<string, unknown>,
	): Promise<string> {
		const result = (await this.client.callTool({
			name,
			arguments: args,
		})) as CallToolResult;
		if (!result.isError) {
			throw new Error(`${name} unexpectedly succeeded: ${resultText(result)}`);
		}
		return resultText(result);
	}

	async callText(name: string, args: Record<string, unknown>): Promise<string> {
		return resultText(await this.call(name, args));
	}

	async close(): Promise<void> {
		await this.client.close();
	}
}

function resultText(result: CallToolResult): string {
	const content = result.content[0];
	if (content?.type !== "text") throw new Error("Expected an MCP text result");
	return content.text;
}
