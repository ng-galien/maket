/**
 * container.ts — Awilix DI types for mcp-maket.
 *
 * Everything a plugin needs is injected: store, bus, documents, ws-registry, etc.
 * Dependencies are resolved by parameter name via Awilix PROXY mode.
 */

import type {
	CallToolResult,
	McpServer,
	ServerContext,
} from "@modelcontextprotocol/server";
import type { AwilixContainer } from "awilix";
import type { z } from "zod";
import type { Activity } from "../services/activity.js";
import type { McpAppViews } from "../services/mcp-app-views.js";

export interface ToolMetadata {
	name: string;
	description: string;
	schema: z.ZodObject<any>;
	/** Tool `_meta`, e.g. `ui.resourceUri` linking an MCP Apps view. */
	_meta?: Record<string, unknown>;
}

export interface ToolHandler {
	metadata: ToolMetadata;
	handler: (
		args: Record<string, unknown>,
		extra: ServerContext,
	) => Promise<CallToolResult>;
}

// ============================================================
// MCP mounting
// ============================================================

/**
 * Register every tool from the container's toolRegistry onto an McpServer.
 * A call holds its library (activity) until the tool ends, even when its
 * client leaves before the answer.
 * Called per-request after a fresh McpServer is created (stateless transport).
 *
 * `onCall` observes the completed tool result — used by the Express server to
 * broadcast an activity bubble over WebSocket. Observer failures deliberately
 * propagate so contract drift cannot disappear behind a successful MCP call.
 */
export function mountTools(
	server: McpServer,
	container: AwilixContainer,
	onCall?: (
		name: string,
		args: Record<string, unknown>,
		result: CallToolResult,
	) => void,
): void {
	const registry: Map<string, ToolHandler> = container.resolve("toolRegistry");
	const activity = container.hasRegistration("activity")
		? container.resolve<Activity>("activity")
		: undefined;

	for (const [, tool] of registry) {
		server.registerTool(
			tool.metadata.name,
			{
				description: tool.metadata.description,
				inputSchema: tool.metadata.schema,
				...(tool.metadata._meta ? { _meta: tool.metadata._meta } : {}),
			},
			async (args, extra) => {
				const work = tool.handler(args, extra);
				const result = await (activity ? activity.track(work) : work);
				onCall?.(tool.metadata.name, args, result);
				return result;
			},
		);
	}
}

/** Register every MCP Apps view as a `ui://` resource: listed with its
 * `_meta.ui`, read as its HTML with the same `_meta.ui`. */
export function mountAppViews(server: McpServer, views: McpAppViews): void {
	for (const view of views.all()) {
		const meta = { ui: view.ui };
		server.registerResource(
			view.name,
			view.uri,
			{ description: view.description, mimeType: view.mimeType, _meta: meta },
			async (uri) => ({
				contents: [
					{
						uri: uri.href,
						mimeType: view.mimeType,
						text: view.html(),
						_meta: meta,
					},
				],
			}),
		);
	}
}
