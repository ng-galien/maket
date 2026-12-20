import {
	ArrowLeft,
	BookOpen,
	Lock,
	Maximize,
	PanelLeft,
	PencilRuler,
	Square,
	Unlock,
} from "lucide-react";
import { openReadingView } from "../desktopCommands";
import { getLang, useT } from "../i18n/useT";
import { browserPath } from "../lib/browserBasePath";
import { useMobileReader } from "../lib/mobileReader";
import { displayWorkspaceCategorySegment } from "../lib/workspaceCategoryDisplay";
import type { Document } from "../store/types";
import { useFocusedDoc, useStore } from "../store/useStore";
import { sendLockDoc, sendPinDoc } from "../store/ws";
import { fitToView } from "../store/zoomBridge";
import { AnnotationToggle } from "./AnnotationToggle";
import { CollectionDockButton } from "./CollectionDataControls";
import { DocumentOutputButtons } from "./DocumentOutputControls";
import { MobileDocumentActions } from "./MobileDocumentActions";
import { fitReadingDocument, ReaderDocumentPicker } from "./ReadingWorkspace";
import { StateDockButton } from "./StateDataControls";
import { selectStructuredCollectionNavigation } from "./StructuredCollectionWorkspace";
import { Tooltip } from "./shared/Tooltip";
import {
	WORKSPACE_ICON_BUTTON_CLASS,
	WORKSPACE_TOGGLE_BUTTON_CLASS,
} from "./shared/toolbarButtonStyles";

const SKIP_LINK_CLASS =
	"sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[var(--z-modal)] focus:rounded-md focus:bg-panel focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-text-1 focus:shadow-lg focus:outline-2 focus:outline-accent";

/** Stable document toolbar composed from the existing commands. */
// This shell adapter intentionally composes document controls owned by existing modules.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
export function WorkspaceHeader({
	onDocumentLock = sendLockDoc,
}: {
	onDocumentLock?: (name: string, locked: boolean) => void;
} = {}) {
	const t = useT();
	const mobileReader = useMobileReader();
	const connected = useStore((state) => state.connected);
	const focusedDoc = useFocusedDoc();
	const docs = useStore((state) => state.docs);
	const docList = useStore((state) => state.docList);
	const workspaces = useStore((state) => state.structuredWorkspaces);
	const structuredNavigation = useStore((state) =>
		Boolean(selectStructuredCollectionNavigation(state)),
	);
	const readOnly = useStore((state) => state.readOnly);
	const workspaceDocNames = useStore((state) => state.workspaceDocNames);
	const setFocusedDoc = useStore((state) => state.setFocusedDoc);
	const closeWorkspaceDocuments = useStore(
		(state) => state.closeWorkspaceDocuments,
	);
	const setLibraryView = useStore((state) => state.setLibraryView);
	const settingsOpen = useStore((state) => state.settingsOpen);
	const closeSettings = useStore((state) => state.closeSettings);
	const macDesktop = window.maketDesktop?.platform === "darwin";
	const openDocumentNames = workspaceDocNames;
	const openDocuments = openDocumentNames.flatMap((name) => {
		const doc = docs.get(name);
		return doc
			? [
					{
						name: doc.name,
						category: doc.category,
						canPin:
							!doc.meta?.structuredWorkspace ||
							doc.meta.structuredWorkspace.role === "item",
						pinned: Boolean(
							docList.find((entry) => entry.name === name)?.pinnedAt ||
								workspaces.some((workspace) =>
									workspace.pinnedItems.some(
										(item) => item.documentName === name,
									),
								),
						),
					},
				]
			: [
					{
						name,
						category:
							docList.find((entry) => entry.name === name)?.category ?? "",
						canPin: false,
						pinned: false,
					},
				];
	});
	const headerClassName = `flex h-14 min-w-0 shrink-0 items-center gap-2.5 border-b border-border bg-panel pr-3 ${
		macDesktop ? "pl-[86px]" : "pl-3"
	}`;

	const skipLabel =
		getLang() === "fr" ? "Aller au contenu principal" : "Skip to main content";
	if (settingsOpen) {
		return (
			<header
				data-workspace-header
				data-settings-header
				data-toolbar-shell
				data-window-drag={window.maketDesktop ? "true" : undefined}
				className={headerClassName}
			>
				<a href="#main-content" className={SKIP_LINK_CLASS}>
					{skipLabel}
				</a>
				<span
					role="status"
					aria-label={
						connected ? t("maket_connected") : t("maket_disconnected")
					}
					className={`h-2 w-2 shrink-0 rounded-full ${
						connected
							? "bg-accent"
							: "bg-danger animate-pulse motion-reduce:animate-none"
					}`}
				/>
				<nav
					aria-label={t("document_location")}
					title={`Maket / ${t("settings")}`}
					className="flex min-w-0 items-center gap-1.5 text-base font-medium text-text-2"
				>
					<MaketBrandButton
						onClick={closeSettings}
						ariaLabel={t("close_settings")}
					/>
					<span aria-hidden="true" className="text-text-3/70">
						/
					</span>
					<span className="text-base font-semibold text-text-1">
						{t("settings")}
					</span>
				</nav>
			</header>
		);
	}

	if (mobileReader)
		return <MobileDocumentHeader doc={focusedDoc} connected={connected} />;

	return (
		<header
			data-workspace-header
			data-toolbar-shell
			data-window-drag={window.maketDesktop ? "true" : undefined}
			className={headerClassName}
		>
			<div className="flex min-w-0 flex-1 items-center gap-2">
				<a href="#main-content" className={SKIP_LINK_CLASS}>
					{skipLabel}
				</a>
				<span
					role="status"
					aria-label={
						connected ? t("maket_connected") : t("maket_disconnected")
					}
					className={`h-2 w-2 shrink-0 rounded-full ${
						connected
							? "bg-accent"
							: "bg-danger animate-pulse motion-reduce:animate-none"
					}`}
				/>
				<div
					data-document-context
					className="flex min-w-0 flex-1 items-center gap-2"
				>
					<DocumentBreadcrumb doc={focusedDoc} />
					<span aria-hidden="true" className="shrink-0 text-text-3/70">
						/
					</span>
					{focusedDoc ? (
						<ReaderDocumentPicker
							documents={openDocuments}
							docName={focusedDoc.name}
							position="top"
							onDocumentChange={setFocusedDoc}
							documentActions={{
								close: (name) => closeWorkspaceDocuments([name]),
								pin: readOnly ? undefined : sendPinDoc,
								closeOthers: () =>
									closeWorkspaceDocuments(
										openDocumentNames.filter(
											(name) => name !== focusedDoc.name,
										),
										{ returnToCollection: false },
									),
								closeAll: () =>
									closeWorkspaceDocuments(openDocumentNames, {
										returnToCollection: false,
									}),
							}}
							variant="header"
							className="min-w-0 max-w-[min(32vw,28rem)] shrink"
							title={t("reader_document")}
						/>
					) : (
						<button
							type="button"
							onClick={() => setLibraryView("docs")}
							className="truncate text-base font-semibold text-accent underline-offset-4 hover:underline"
						>
							{t("open_document")}
						</button>
					)}
					{!mobileReader && (
						<>
							<CollectionDockButton />
							<StateDockButton />
						</>
					)}
				</div>
			</div>

			{focusedDoc && !mobileReader && (
				<div className="flex shrink-0 items-center gap-0.5 overflow-x-auto">
					<ReadingButton doc={focusedDoc} />
					{!structuredNavigation && <AnnotationToggle doc={focusedDoc} />}
					<ComposerButton doc={focusedDoc} />
					<FitButton />
					<DocumentLockButton doc={focusedDoc} onToggle={onDocumentLock} />
					<DocumentOutputButtons docName={focusedDoc.name} />
				</div>
			)}
		</header>
	);
}

function DocumentBreadcrumb({ doc }: { doc: Document | null }) {
	const t = useT();
	const filterByCategory = useStore((state) => state.filterDocumentsByCategory);
	const filterWorkspaces = useStore(
		(state) => state.filterStructuredWorkspaces,
	);
	const ownership = doc?.meta?.structuredWorkspace;
	const categorySegments = doc?.category?.split("/").filter(Boolean) ?? [];
	const navigate = (path: string, index: number) => {
		if (ownership) {
			filterWorkspaces(index > 1 ? ownership.workspaceId : null);
		} else {
			filterByCategory(path);
		}
	};
	const crumbs = [
		{ segment: "Maket", path: "", displayPath: "" },
		...categorySegments.map((segment, index) => ({
			segment: displayWorkspaceCategorySegment(
				segment,
				t("structured_workspaces"),
			),
			path: categorySegments.slice(0, index + 1).join("/"),
			displayPath: categorySegments
				.slice(0, index + 1)
				.map((part) =>
					displayWorkspaceCategorySegment(part, t("structured_workspaces")),
				)
				.join("/"),
		})),
	];
	const label = crumbs.map((crumb) => crumb.segment).join(" / ");
	return (
		<nav
			aria-label={t("document_location")}
			title={label}
			className="flex min-w-0 shrink items-center gap-1.5 overflow-hidden text-base font-medium text-text-2"
		>
			{crumbs.map(({ segment, path, displayPath }, index) => (
				<span key={path || "maket"} className="contents">
					{index > 0 && (
						<span aria-hidden="true" className="shrink-0 text-text-3/70">
							/
						</span>
					)}
					{index === 0 ? (
						<MaketBrandButton
							onClick={() => navigate(path, index)}
							ariaLabel={t(
								ownership
									? "clear_workspace_filters"
									: "clear_document_category_filters",
							)}
						/>
					) : (
						<button
							type="button"
							onClick={() => navigate(path, index)}
							aria-label={t(
								ownership
									? "filter_workspaces_by_category"
									: "filter_documents_by_category",
								{
									category: displayPath,
								},
							)}
							className="min-w-0 truncate rounded-sm transition-colors duration-100 hover:text-text-1 hover:underline hover:underline-offset-2"
						>
							{segment}
						</button>
					)}
				</span>
			))}
		</nav>
	);
}

function MaketBrandButton({
	onClick,
	ariaLabel,
}: {
	onClick: () => void;
	ariaLabel: string;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			title="Maket"
			aria-label={ariaLabel}
			className="shrink-0 rounded-sm opacity-90 transition-opacity duration-100 hover:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
		>
			<img
				src={browserPath("/favicon.svg?v=4")}
				alt=""
				aria-hidden="true"
				data-maket-brand-mark
				className="h-5 w-5 rounded-[3px]"
			/>
		</button>
	);
}

function ReadingButton({ doc }: { doc: Document }) {
	const t = useT();
	const hasCollectionNavigation = useStore((state) =>
		Boolean(selectStructuredCollectionNavigation(state)),
	);
	const layout = useStore((state) => state.structuredWorkspaceLayout);
	const setLayout = useStore((state) => state.setStructuredWorkspaceLayout);
	if (hasCollectionNavigation) {
		const split = layout === "split";
		const label = t("workspace_display_toggle", {
			current: t(
				split ? "structured_navigation_split" : "structured_navigation_single",
			),
			next: t(
				split ? "structured_navigation_single" : "structured_navigation_split",
			),
		});
		return (
			<Tooltip>
				<button
					type="button"
					data-workspace-layout-toggle
					aria-label={label}
					aria-pressed={split}
					title={label}
					onClick={() => setLayout(split ? "single" : "split")}
					className={`${WORKSPACE_ICON_BUTTON_CLASS} max-[955px]:hidden`}
				>
					{split ? (
						<PanelLeft size={19} strokeWidth={1.8} aria-hidden="true" />
					) : (
						<Square size={19} strokeWidth={1.8} aria-hidden="true" />
					)}
				</button>
			</Tooltip>
		);
	}
	return (
		<Tooltip>
			<button
				type="button"
				onClick={openReadingView}
				title={t("reading_view")}
				aria-label={t("reading_view")}
				data-doc-name={doc.name}
				className={WORKSPACE_ICON_BUTTON_CLASS}
			>
				<BookOpen size={19} strokeWidth={1.8} aria-hidden="true" />
			</button>
		</Tooltip>
	);
}

function FitButton() {
	const t = useT();
	const doc = useFocusedDoc();
	const ownership = doc?.meta?.structuredWorkspace;
	return (
		<Tooltip>
			<button
				type="button"
				onClick={() =>
					ownership && ownership.role !== "template" && doc
						? fitReadingDocument(doc.name)
						: fitToView()
				}
				title={t("fit")}
				aria-label={t("fit")}
				className={WORKSPACE_ICON_BUTTON_CLASS}
			>
				<Maximize size={19} strokeWidth={1.8} aria-hidden="true" />
			</button>
		</Tooltip>
	);
}

function DocumentLockButton({
	doc,
	onToggle,
}: {
	doc: Document;
	onToggle: (name: string, locked: boolean) => void;
}) {
	const t = useT();
	const locked = doc.meta?.locked === true;
	const label = locked ? t("doc_unlock") : t("doc_lock");
	return (
		<Tooltip>
			<button
				type="button"
				onClick={() => onToggle(doc.name, !locked)}
				title={label}
				aria-label={label}
				aria-pressed={locked}
				className={`flex h-9 w-9 items-center justify-center rounded-md transition-colors ${
					locked
						? "bg-accent-soft text-accent"
						: "text-text-2 hover:bg-input hover:text-text-1"
				}`}
			>
				{locked ? (
					<Unlock size={19} strokeWidth={1.8} aria-hidden="true" />
				) : (
					<Lock size={19} strokeWidth={1.8} aria-hidden="true" />
				)}
			</button>
		</Tooltip>
	);
}

function MobileDocumentHeader({
	doc,
	connected,
}: {
	doc: Document | null;
	connected: boolean;
}) {
	const t = useT();
	const workspaces = useStore((s) => s.structuredWorkspaces);
	const owner = doc?.meta?.structuredWorkspace;
	const workspace = workspaces.find((w) => w.id === owner?.workspaceId);
	const collection = owner?.collectionId
		? workspace?.representationSchema.collections[owner.collectionId]
		: null;
	const context =
		collection?.name ??
		doc?.category?.split("/").filter(Boolean).at(-1) ??
		t("documents");
	const navigate = () =>
		owner
			? useStore.getState().filterStructuredWorkspaces(owner.workspaceId)
			: useStore.getState().filterDocumentsByCategory(doc?.category ?? "");
	return (
		<header
			data-workspace-header
			data-mobile-simple-header
			className="flex shrink-0 items-center gap-2 border-b border-border bg-panel px-3 py-2"
		>
			<a href="#main-content" className={SKIP_LINK_CLASS}>
				{getLang() === "fr"
					? "Aller au contenu principal"
					: "Skip to main content"}
			</a>
			<span
				role="status"
				aria-label={connected ? t("maket_connected") : t("maket_disconnected")}
				className={`size-2 shrink-0 rounded-full ${connected ? "bg-accent" : "bg-danger"}`}
			/>
			<button
				type="button"
				onClick={navigate}
				aria-label={t(owner ? "mobile_open_workspace" : "mobile_open_folder", {
					name: owner ? (workspace?.name ?? context) : context,
				})}
				className="flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left"
			>
				<ArrowLeft size={22} className="shrink-0" aria-hidden="true" />
				<span className="min-w-0 flex-1">
					<span className="block truncate text-[0.8125rem] text-text-3">
						{context}
					</span>
					<span className="line-clamp-2 break-words text-base font-semibold leading-snug text-text-1">
						{doc?.name ?? t("open_document")}
					</span>
				</span>
			</button>
			{doc && (
				<MobileDocumentActions
					key={doc.id}
					doc={doc}
					placement="reader"
					workspaceId={owner?.workspaceId}
					collectionId={owner?.collectionId}
				/>
			)}
		</header>
	);
}

function ComposerButton({ doc }: { doc: Document }) {
	const t = useT();
	const composerDocName = useStore((s) => s.composerDocName);
	const readOnly = useStore((s) => s.readOnly);
	const structuredNavigation = useStore((s) =>
		Boolean(selectStructuredCollectionNavigation(s)),
	);
	const active = composerDocName === doc.name && !structuredNavigation;
	return (
		<Tooltip>
			<button
				type="button"
				data-composer-toggle
				aria-label={t("hand_composer")}
				title={t(
					readOnly
						? "hand_read_only"
						: structuredNavigation
							? "hand_template"
							: doc.meta?.locked
								? "hand_locked"
								: "hand_composer",
				)}
				aria-pressed={active}
				disabled={readOnly || structuredNavigation}
				onClick={() =>
					useStore.getState().setComposerDocName(active ? null : doc.name)
				}
				className={`${WORKSPACE_TOGGLE_BUTTON_CLASS} ${active ? "bg-accent-soft text-accent" : "text-text-2 hover:bg-input hover:text-text-1"}`}
			>
				<PencilRuler size={19} strokeWidth={1.8} aria-hidden="true" />
			</button>
		</Tooltip>
	);
}
