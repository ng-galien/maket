import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../i18n/useT";
import { useStore } from "../store/useStore";
import { LinkedDocumentView } from "./LinkedDocumentView";

const sendLoadLinkedDoc = vi.fn((..._args: unknown[]) => true);
const sendLoadDoc = vi.fn((..._args: unknown[]) => true);

vi.mock("../store/ws", () => ({
	sendLoadLinkedDoc: (...args: unknown[]) => sendLoadLinkedDoc(...args),
	sendLoadDoc: (...args: unknown[]) => sendLoadDoc(...args),
}));

vi.mock("./ReadingWorkspace", () => ({
	ReaderSurface: ({ doc }: { doc: { name: string } }) => (
		<div data-reader-surface>{doc.name}</div>
	),
	scrollToReadingPage: () => {},
}));

vi.mock("./WorkspaceDoc", () => ({
	collectionPageViews: () => [],
}));

const initial = useStore.getState();

beforeEach(() => {
	setLang("en");
	useStore.setState({
		connected: true,
		settingsHydrated: true,
		docList: [],
		docs: new Map(),
		focusedDocName: null,
		missingLinkedDocumentId: null,
	});
});

afterEach(() => {
	cleanup();
	sendLoadLinkedDoc.mockClear();
	sendLoadDoc.mockClear();
	useStore.setState(initial, true);
});

describe("LinkedDocumentView", () => {
	it("asks the server for the linked document by its identifier and shows it, with an empty document list", async () => {
		render(<LinkedDocumentView documentId="item-doc" />);
		expect(sendLoadLinkedDoc).toHaveBeenCalledWith("item-doc", undefined);
		expect(sendLoadDoc).not.toHaveBeenCalled();
		await act(async () => {
			useStore.setState({
				docs: new Map([
					[
						"Ship the release",
						{
							id: "item-doc",
							name: "Ship the release",
							pages: [],
						} as never,
					],
				]),
			});
		});
		expect(
			document.querySelector('[data-linked-document="item-doc"]'),
		).not.toBeNull();
		expect(
			screen.getByText("Ship the release", { selector: "h1" }),
		).toBeTruthy();
		expect(screen.queryByText("Document not found.")).toBeNull();
	});

	it("tells the reader the document is not found when the server answers that no document bears the identifier", async () => {
		render(<LinkedDocumentView documentId="gone" />);
		expect(screen.queryByText("Document not found.")).toBeNull();
		await act(async () => {
			useStore.setState({ missingLinkedDocumentId: "gone" });
		});
		expect(screen.getByText("Document not found.")).toBeTruthy();
	});
});
