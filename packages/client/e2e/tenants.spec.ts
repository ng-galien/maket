import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./isolated-test";
import { McpTestClient } from "./mcp-test-client";
import {
	createDocument,
	openLibraryView,
	openWorkspace,
} from "./workspace-test";

const IMAGE = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"fixtures",
	"agent-bundle-logo.svg",
);

test.skip(
	!process.env.MAKET_POSTGRES_URL,
	"Several libraries in one server are served on PostgreSQL only.",
);
test.use({ libraryCount: 2 });

test("keeps a document and its image in the library that created them", async ({
	libraries,
	browser,
}) => {
	const [a, b] = libraries;
	if (!a || !b) throw new Error("Two libraries are expected");
	const agentA = await McpTestClient.connect(a.url);
	const agentB = await McpTestClient.connect(b.url);
	let documentId: string;
	try {
		await agentA.importImage(IMAGE, { filename: "seulement-a.svg" });
		await createDocument(agentA, "Seulement A", {
			html: '<main data-id="page"><img data-id="logo" src="/assets/seulement-a.svg" alt="Logo de A"></main>',
		});
		documentId = (
			JSON.parse(
				await agentA.callText("maket_doc", {
					action: "link",
					doc: "Seulement A",
				}),
			) as { documentId: string }
		).documentId;
		await createDocument(agentB, "Seulement B");
	} finally {
		await agentA.close();
		await agentB.close();
	}

	const windowA = await (
		await browser.newContext({ baseURL: a.url })
	).newPage();
	const windowB = await (
		await browser.newContext({ baseURL: b.url })
	).newPage();
	await openWorkspace(windowA);
	await openWorkspace(windowB);
	const listA = await openLibraryView(windowA, "docs");
	const listB = await openLibraryView(windowB, "docs");
	await expect(
		listA.getByRole("button", { name: "Seulement A", exact: true }),
	).toBeVisible();
	await expect(
		listB.getByRole("button", { name: "Seulement B", exact: true }),
	).toBeVisible();
	await expect(
		listB.getByRole("button", { name: "Seulement A", exact: true }),
	).toHaveCount(0);

	await windowB.goto(`/documents/${documentId}/read`);
	await expect(windowB.getByText("Document not found.")).toBeVisible();

	expect((await windowA.request.get("/assets/seulement-a.svg")).status()).toBe(
		200,
	);
	expect((await windowB.request.get("/assets/seulement-a.svg")).status()).toBe(
		404,
	);
	await windowA.context().close();
	await windowB.context().close();
});
