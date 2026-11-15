import type { Collection } from "@maket/shared";
import { createDocument } from "@maket/store";
import { describe, expect, it } from "vitest";
import {
	cursorRenderOptions,
	renderCollectionDocument,
} from "./collection-render.js";

const clients: Collection = {
	name: "clients",
	schema: {
		type: "object",
		properties: { client_name: { type: "string" } },
		required: ["client_name"],
		additionalProperties: false,
	},
	members: [
		{ id: "client_1", position: 1, data: { client_name: "Beta" } },
		{ id: "client_0", position: 0, data: { client_name: "Acme" } },
	],
};

const offers: Collection = {
	name: "offers",
	schema: {
		type: "object",
		properties: { offer_name: { type: "string" } },
		required: ["offer_name"],
		additionalProperties: false,
	},
	members: [{ id: "offer_0", position: 0, data: { offer_name: "Audit" } }],
};

describe("renderCollectionDocument", () => {
	it("expands each linked page for every collection member", () => {
		const doc = createDocument({
			name: "poster",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					id: "cover",
					name: "Cover",
					elements: [],
					html: "<p>Cover {{ page.number }}/{{ page.total }}</p>",
				},
				{
					id: "client",
					name: "Client",
					elements: [],
					collection: { name: "clients" },
					html: "<h1>{{ client_name }}</h1><p>{{ member.number }}/{{ member.total }} {{ page.number }}/{{ page.total }}</p>",
				},
				{
					id: "offer",
					name: "Offer",
					elements: [],
					collection: { name: "offers" },
					html: "<h2>{{ offer_name }}</h2><p>{{ member.number }}/{{ member.total }} {{ page.number }}/{{ page.total }}</p>",
				},
			],
		});

		const rendered = renderCollectionDocument(
			doc,
			new Map([
				["clients", clients],
				["offers", offers],
			]),
		);

		expect(rendered.pages.map((page) => page.html)).toEqual([
			"<p>Cover {{ page.number }}/{{ page.total }}</p>",
			"<h1>Acme</h1><p>1/2 2/4</p>",
			"<h1>Beta</h1><p>2/2 3/4</p>",
			"<h2>Audit</h2><p>1/1 4/4</p>",
		]);
	});

	it("fails when a linked collection is missing", () => {
		const doc = createDocument({
			name: "poster",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					id: "client",
					name: "Client",
					elements: [],
					collection: { name: "clients" },
					html: "<h1>{{ client_name }}</h1>",
				},
			],
		});

		expect(() => renderCollectionDocument(doc, new Map())).toThrow(
			'Collection "clients" not found.',
		);
	});
});

describe("per-page render selections", () => {
	function twoPageDoc() {
		return createDocument({
			name: "poster",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					id: "list",
					name: "List",
					elements: [],
					collection: { name: "clients" },
					html: "<h1>{{ client_name }}</h1>",
				},
				{
					id: "detail",
					name: "Detail",
					elements: [],
					collection: { name: "clients" },
					html: "<p>{{ client_name }}</p>",
				},
			],
		});
	}

	it("lets two pages bound to the same collection render differently", () => {
		const rendered = renderCollectionDocument(
			twoPageDoc(),
			new Map([["clients", clients]]),
			{
				pages: {
					list: { mode: "all" },
					detail: { mode: "rendered", memberId: "client_1" },
				},
			},
		);
		expect(rendered.pages.map((page) => page.html)).toEqual([
			"<h1>Acme</h1>",
			"<h1>Beta</h1>",
			"<p>Beta</p>",
		]);
	});

	it("per-page selections take precedence over per-collection ones", () => {
		const rendered = renderCollectionDocument(
			twoPageDoc(),
			new Map([["clients", clients]]),
			{
				pages: { detail: { mode: "template" } },
				collections: {
					clients: { mode: "rendered", memberId: "client_0" },
				},
			},
		);
		expect(rendered.pages.map((page) => page.html)).toEqual([
			"<h1>Acme</h1>",
			"<p>{{ client_name }}</p>",
		]);
	});
});

describe("cursorRenderOptions", () => {
	it("maps each bound page's cursor onto per-page selections", async () => {
		const doc = twoPagesForCursor();
		const options = await cursorRenderOptions(
			doc,
			async (docName, pageIndex) => ({
				docName,
				pageIndex,
				collection: "clients",
				mode: pageIndex === 0 ? "all" : "rendered",
				memberId: pageIndex === 0 ? null : "client_1",
			}),
		);
		expect(options).toEqual({
			pages: {
				list: { mode: "all", memberId: null },
				detail: { mode: "rendered", memberId: "client_1" },
			},
		});
	});

	it("forces one mode across bound pages when asked", async () => {
		const doc = twoPagesForCursor();
		const options = await cursorRenderOptions(
			doc,
			async (docName, pageIndex) => ({
				docName,
				pageIndex,
				collection: "clients",
				mode: "template",
				memberId: "client_0",
			}),
			"all",
		);
		expect(options.pages?.list?.mode).toBe("all");
		expect(options.pages?.detail?.mode).toBe("all");
	});

	function twoPagesForCursor() {
		return createDocument({
			name: "poster",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					id: "list",
					name: "List",
					elements: [],
					collection: { name: "clients" },
					html: "<h1>{{ client_name }}</h1>",
				},
				{
					id: "detail",
					name: "Detail",
					elements: [],
					collection: { name: "clients" },
					html: "<p>{{ client_name }}</p>",
				},
				{ id: "static", name: "Static", elements: [], html: "<p>s</p>" },
			],
		});
	}
});
