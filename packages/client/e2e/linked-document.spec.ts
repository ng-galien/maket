import {
	createDocument,
	expect,
	openLibraryView,
	openWorkspace,
	test,
} from "./workspace-test";

test("opens a document-only phone reader without moving the Mac workspace", async ({
	mcp,
	page,
}) => {
	await openWorkspace(page);
	await createDocument(mcp, "Mac document");
	await createDocument(mcp, "Phone document", {
		html: '<main data-id="page"><h1 data-id="title">Phone reading content</h1></main>',
	});
	await mcp.call("maket_page", {
		action: "add",
		doc: "Phone document",
		name: "Second page",
		html: '<main data-id="second"><h1 data-id="second-title">More to read</h1></main>',
	});
	await mcp.call("maket_workspace", {
		action: "focus",
		doc: "Mac document",
		page: 1,
	});
	await expect(page.locator('[data-doc="Mac document"]')).toBeVisible();
	const link = JSON.parse(
		await mcp.callText("maket_doc", { action: "link", doc: "Phone document" }),
	) as { documentId: string; path: string };
	const phone = await page.context().newPage();
	await phone.setViewportSize({ width: 412, height: 915 });
	try {
		await phone.goto(link.path);
		expect(new URL(phone.url()).pathname).toBe(link.path.split("?")[0]);
		await expect(
			phone.locator(`[data-linked-document="${link.documentId}"]`),
		).toBeVisible();
		await expect(phone.getByText("Phone reading content")).toBeVisible();
		const headerBottom = await phone
			.locator("[data-linked-document] header")
			.evaluate((element) => element.getBoundingClientRect().bottom);
		const contentTop = await phone
			.getByRole("heading", { name: "Phone reading content" })
			.evaluate((element) => element.getBoundingClientRect().top);
		expect(contentTop).toBeGreaterThan(headerBottom);
		await expect(phone.getByRole("button", { name: /zoom in/i })).toBeVisible();
		const zoom = phone.locator("[data-reader-zoom]");
		const initialZoom = await zoom.evaluate((element) =>
			Number.parseFloat(element.style.zoom),
		);
		await phone.getByRole("button", { name: /zoom in/i }).click();
		await expect
			.poll(() =>
				zoom.evaluate((element) => Number.parseFloat(element.style.zoom)),
			)
			.toBeGreaterThan(initialZoom);
		await phone.getByRole("button", { name: /next page/i }).click();
		await expect(phone.getByText("2/2")).toBeVisible();
		await mcp.call("maket_html", {
			action: "set",
			doc: "Phone document",
			page: 2,
			html: '<main data-id="second"><h1 data-id="second-title">Updated for phone</h1></main>',
		});
		await expect(phone.getByText("Updated for phone")).toBeVisible();
		await expect(phone.locator("[data-library-panel]")).toHaveCount(0);
		await expect(page.locator('[data-doc="Mac document"]')).toBeVisible();
	} finally {
		await phone.close();
	}
});

test.describe("reading link of an item document absent from memory", () => {
	test.use({ documentCacheSize: "1" });

	test("opens the reading link of an item document the server no longer holds in memory", async ({
		mcp,
		page,
	}) => {
		const workspaceName = "Linked backlog";
		const itemDocument = "Read me later";
		await openWorkspace(page);
		await mcp.call("maket_structured_workspace", {
			action: "create",
			workspace: workspaceName,
			data_schema: {
				type: "object",
				properties: { title: { type: "string" }, id: { type: "string" } },
				required: ["title", "id"],
				additionalProperties: false,
			},
			representation_schema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		await mcp.call("maket_structured_workspace", {
			action: "add_item",
			workspace: workspaceName,
			item: "later",
			collection: "items",
			binding: "item",
			document_name: itemDocument,
			data: { title: itemDocument, id: "later" },
		});
		const library = await openLibraryView(page, "structured-workspaces");
		await library
			.locator("[data-structured-workspace]")
			.filter({ hasText: workspaceName })
			.locator("button")
			.first()
			.click();
		await library
			.getByRole("button", { name: "Open collection index Items" })
			.click();
		const indexPane = page.locator("[data-structured-index-pane]");
		await indexPane.locator(`[data-maket-document="${itemDocument}"]`).click();
		await expect(
			page
				.locator("[data-structured-item-pane]")
				.locator(`[data-doc="${itemDocument}"]`),
		).toBeVisible();
		const link = await mcp.callJson<{ documentId: string; path: string }>(
			"maket_doc",
			{ action: "link", doc: itemDocument },
		);
		const context = page.context();
		await page.close();
		for (const name of ["Elsewhere one", "Elsewhere two"])
			await createDocument(mcp, name);
		await mcp.call("maket_doc", { action: "lookup", doc: "Elsewhere one" });
		const reader = await context.newPage();
		await reader.setViewportSize({ width: 412, height: 915 });
		try {
			await reader.goto(link.path);
			await expect(
				reader.locator(`[data-linked-document="${link.documentId}"]`),
			).toBeVisible();
			await expect(reader.getByText("Document not found.")).toHaveCount(0);
			await expect(
				reader.locator("[data-linked-document] header h1"),
			).toHaveText(itemDocument);
		} finally {
			await reader.close();
		}
	});
});
