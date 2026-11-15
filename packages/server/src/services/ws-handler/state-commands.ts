import type {
	LocalizedMessage,
	WorkspaceCommand,
	WorkspaceSignal,
} from "@maket/shared";
import { localizedOf } from "@maket/shared";
import type WebSocket from "ws";
import type { WsHandlerContext } from "./context.js";

export async function handleStatePatch(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "state_patch" }>,
	ws: WebSocket,
): Promise<void> {
	const doc = await ctx.documents.resolveOrLoad(msg.docName);
	if (!doc) {
		sendResult(ws, msg.requestId, false, undefined, {
			key: "msg_document_not_found",
			params: { name: msg.docName },
		});
		return;
	}
	if (doc.meta?.locked === true) {
		await ctx.broadcastState(doc);
		sendResult(ws, msg.requestId, false, undefined, {
			key: "msg_document_locked",
			params: { name: doc.name },
		});
		return;
	}
	const refused = async (error: unknown) => {
		await ctx.broadcastState(doc);
		sendResult(ws, msg.requestId, false, undefined, localizedOf(error));
	};
	ctx.documentStateMutations
		.patchTerminal(msg.docName, msg.expectedRevision, msg.operation)
		.then(
			(revision) => sendResult(ws, msg.requestId, true, revision.revision),
			refused,
		);
}

function sendResult(
	ws: WebSocket,
	requestId: string,
	ok: boolean,
	revision?: number,
	message?: LocalizedMessage,
): void {
	const signal: Extract<WorkspaceSignal, { type: "state_patch_result" }> = {
		type: "state_patch_result",
		requestId,
		ok,
		revision,
		message,
	};
	ws.send(JSON.stringify(signal));
}
