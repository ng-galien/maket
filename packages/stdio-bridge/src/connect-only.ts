import {
	Client,
	type Resource,
	StreamableHTTPClientTransport,
	type Tool,
} from "@modelcontextprotocol/client";
import {
	McpServer,
	type RegisteredResource,
	type RegisteredTool,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { readVersion } from "./commands/_version.ts";
import { probeServer } from "./probe.ts";
import {
	listAllResources,
	listAllTools,
	registerProxyResources,
	registerProxyTools,
	waitForStdioClose,
} from "./proxy-tools.ts";

type DownstreamServer = {
	server: McpServer;
	proxiedTools: RegisteredTool[];
	proxiedResources: RegisteredResource[];
};

type ConnectOnlyState = {
	client?: Client;
	tools: Tool[];
	resources: Resource[];
	servers: Set<DownstreamServer>;
};

function createWaitingServer(state: ConnectOnlyState): McpServer {
	const server = new McpServer(
		{ name: "maket", version: readVersion() },
		{
			capabilities: {
				tools: { listChanged: true },
				resources: { listChanged: true },
			},
		},
	);
	server.registerTool(
		"maket_app_status",
		{
			title: "Maket App status",
			description:
				"Check whether Maket App is open and ready for visual document work.",
		},
		async () => ({
			content: [
				{
					type: "text",
					text: state.client
						? "Maket App is open and ready."
						: "Maket App is not open. Open Maket App; this connector will attach automatically. You do not need to reinstall it or restart Claude.",
				},
			],
		}),
	);

	const downstream: DownstreamServer = {
		server,
		proxiedTools: [],
		proxiedResources: [],
	};
	state.servers.add(downstream);
	forgetOnClose(state, downstream);
	downstream.proxiedTools = registerProxyTools(
		server,
		state.tools,
		() => state.client,
	);
	downstream.proxiedResources = registerProxyResources(
		server,
		state.resources,
		() => state.client,
	);
	return server;
}

/** Drop a closed session so refreshes stop walking servers nobody listens to. */
function forgetOnClose(
	state: ConnectOnlyState,
	downstream: DownstreamServer,
): void {
	const protocol = downstream.server.server;
	const previous = protocol.onclose;
	protocol.onclose = () => {
		state.servers.delete(downstream);
		previous?.();
	};
}

function refreshDownstreamServers(state: ConnectOnlyState): void {
	for (const downstream of state.servers) {
		for (const tool of downstream.proxiedTools) tool.remove();
		for (const resource of downstream.proxiedResources) resource.remove();
		downstream.proxiedTools = registerProxyTools(
			downstream.server,
			state.tools,
			() => state.client,
		);
		downstream.proxiedResources = registerProxyResources(
			downstream.server,
			state.resources,
			() => state.client,
		);
		if (downstream.server.isConnected()) {
			downstream.server.sendToolListChanged();
			downstream.server.sendResourceListChanged();
		}
	}
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) return resolve();
		const timer = setTimeout(resolve, ms);
		signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				resolve();
			},
			{ once: true },
		);
	});
}

async function monitorMaketApp(
	state: ConnectOnlyState,
	port: number,
	host: string,
	log: (message: string) => void,
	signal: AbortSignal,
): Promise<void> {
	let waitingLogged = false;
	while (!signal.aborted) {
		if (state.client && !(await probeServer(port, host, 500))) {
			await state.client.close().catch(() => {});
			state.client = undefined;
			state.tools = [];
			state.resources = [];
			refreshDownstreamServers(state);
			waitingLogged = false;
		}

		if (!state.client) {
			if (await connectMaketApp(state, port, host, log, signal, true))
				waitingLogged = false;
			if (!state.client && !waitingLogged) {
				log("Maket App is not open; connector ready and waiting");
				waitingLogged = true;
			}
		}
		await delay(1_000, signal);
	}
	await state.client?.close().catch(() => {});
}

function mcpEndpointUrl(host: string, port: number): URL | null {
	return URL.parse(`http://${host}:${port}/mcp`);
}

async function connectMaketApp(
	state: ConnectOnlyState,
	port: number,
	host: string,
	log: (message: string) => void,
	signal: AbortSignal,
	refreshServers: boolean,
): Promise<boolean> {
	if (!(await probeServer(port, host, 500))) return false;

	const candidate = new Client(
		{ name: "maket-stdio-gateway", version: readVersion() },
		{ versionNegotiation: { mode: "auto" } },
	);
	try {
		const endpoint = mcpEndpointUrl(host, port);
		if (!endpoint) return false;
		await candidate.connect(new StreamableHTTPClientTransport(endpoint), {
			signal,
			timeout: 3_000,
		});
		state.tools = await listAllTools(candidate);
		state.resources = await listAllResources(candidate).catch(() => []);
		state.client = candidate;
		if (refreshServers) refreshDownstreamServers(state);
		log(`Maket App connected; exposing ${state.tools.length} tools over stdio`);
		return true;
	} catch {
		await candidate.close().catch(() => {});
		return false;
	}
}

export async function runConnectOnlyBridge(
	port: number,
	host: string,
	log: (message: string) => void,
): Promise<void> {
	const state: ConnectOnlyState = {
		tools: [],
		resources: [],
		servers: new Set(),
	};
	const stop = new AbortController();
	await connectMaketApp(state, port, host, log, stop.signal, false);
	const monitor = monitorMaketApp(state, port, host, log, stop.signal);
	const handle = serveStdio(() => createWaitingServer(state), {
		onerror: (error) => log(`stdio: ${error.stack ?? error.message}`),
	});
	await waitForStdioClose(async () => {
		stop.abort();
		await handle.close();
	});
	await monitor;
	log("stdio closed; exiting");
}
