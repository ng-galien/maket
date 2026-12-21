import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n/useT";
import { applyMobileDefault } from "../lib/mobileHistory";
import { useMobileReader } from "../lib/mobileReader";
import { useMobileNavigation } from "../lib/useMobileNavigation";
import { useStore } from "../store/useStore";
import { Board } from "./Board";
import {
	CollectionWorkspace,
	selectCollectionWorkspaceLayout,
} from "./CollectionWorkspace";
import { ComposerPanelHost } from "./ComposerPanelHost";
import { LibraryPanel } from "./LibraryPanel";
import { MobileExplorer } from "./MobileExplorer";
import { MobileReadingNavigation } from "./MobileReadingNavigation";
import { Popover } from "./Popover";
import { ReadingWorkspace } from "./ReadingWorkspace";
import { SettingsPage } from "./SettingsPage";
import { StateWorkspace } from "./StateWorkspace";
import {
	StructuredCollectionWorkspace,
	selectStructuredCollectionNavigation,
} from "./StructuredCollectionWorkspace";
import { WorkspaceHeader } from "./WorkspaceHeader";

// Shell composition intentionally coordinates the independently owned UI zones.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
export function AppShell({ locked }: { locked: boolean }) {
	const t = useT();
	const mobileReader = useMobileReader();
	useMobileNavigation(mobileReader);
	const focusedDocName = useStore((state) => state.focusedDocName);
	const composerDocName = useStore((s) => s.composerDocName);
	useEffect(() => {
		if (composerDocName && composerDocName !== focusedDocName)
			useStore.getState().setComposerDocName(null);
	}, [composerDocName, focusedDocName]);
	useEffect(() => {
		if (mobileReader && !focusedDocName && !useStore.getState().libraryOpen)
			applyMobileDefault(() =>
				useStore.getState().setLibraryView("structured-workspaces"),
			);
	}, [mobileReader, focusedDocName]);
	const canvasRef = useRef<HTMLDivElement>(null);
	const [libraryOverlay, setLibraryOverlay] = useState(false);
	const libraryOpen = useStore((state) => state.libraryOpen);
	const libraryPinned = useStore((state) => state.libraryPinned);
	const settingsOpen = useStore((state) => state.settingsOpen);
	const closeLastPanel = useStore((state) => state.closeLastPanel);
	const setDataDockMode = useStore((state) => state.setDataDockMode);
	const structuredNavigation = useStore((state) =>
		Boolean(selectStructuredCollectionNavigation(state)),
	);
	const collectionLayout = useStore(selectCollectionWorkspaceLayout);
	const structuredLayout = useStore((state) => state.structuredWorkspaceLayout);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (document.querySelector('[role="dialog"]')) return;
			if (!libraryOpen && !settingsOpen) return;
			closeLastPanel();
			requestAnimationFrame(() => canvasRef.current?.focus());
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [closeLastPanel, libraryOpen, settingsOpen]);

	const expandedDocumentPreview =
		!mobileReader && collectionLayout === "expanded-linked";
	const dataOnly = !mobileReader && collectionLayout === "expanded-data";
	const WorkspaceSurface = settingsOpen ? "div" : "main";
	return (
		<div
			data-app-shell
			data-mobile-reader={mobileReader || undefined}
			className="relative flex h-full w-full flex-col overflow-hidden bg-app"
		>
			{!(mobileReader && libraryOpen && !settingsOpen) && <WorkspaceHeader />}
			<div data-shell-workarea className="relative flex min-h-0 flex-1">
				{libraryOpen && (mobileReader || !libraryPinned || libraryOverlay) && (
					<button
						type="button"
						data-panel-scrim
						aria-label={t("close_active_panel")}
						onClick={closeLastPanel}
						className={`absolute inset-0 z-[calc(var(--z-panel)-1)] bg-black/15 backdrop-blur-[1px] ${libraryOverlay ? "" : "hidden max-[959px]:block"}`}
					/>
				)}
				{mobileReader ? (
					<MobileExplorer />
				) : (
					<LibraryPanel
						collectionNavigation={
							structuredNavigation &&
							structuredLayout === "split" &&
							!settingsOpen
						}
						onOverlayChange={setLibraryOverlay}
					/>
				)}
				<WorkspaceSurface
					id="main-content"
					data-workspace-surface
					onPointerDownCapture={() => {
						if (
							libraryOpen &&
							(mobileReader || !libraryPinned || libraryOverlay)
						)
							closeLastPanel();
					}}
					inert={mobileReader && libraryOpen && !settingsOpen}
					className={`relative flex min-w-0 flex-1 flex-col ${mobileReader && libraryOpen && !settingsOpen ? "invisible pointer-events-none" : ""}`}
				>
					{settingsOpen ? (
						<SettingsPage />
					) : (
						<>
							<div
								ref={canvasRef}
								tabIndex={-1}
								data-canvas-workspace
								data-document-preview={expandedDocumentPreview || undefined}
								className={`relative min-h-0 flex-1 outline-hidden transition-[flex-basis,opacity] duration-200 ${
									dataOnly
										? "hidden"
										: expandedDocumentPreview
											? "opacity-75"
											: ""
								}`}
							>
								{structuredNavigation ? (
									<StructuredCollectionWorkspace />
								) : mobileReader ? (
									<ReadingWorkspace shell />
								) : (
									<Board locked={locked} />
								)}
								{expandedDocumentPreview && (
									<button
										type="button"
										onClick={() => setDataDockMode("split")}
										className="absolute inset-0 z-10 flex items-start justify-center bg-app/10 pt-3 text-xs font-semibold text-text-2 transition-colors hover:bg-app/25 hover:text-text-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
									>
										<span className="rounded-full border border-border bg-panel/95 px-3 py-1 shadow-sm">
											{t("collection_document_return_split")}
										</span>
									</button>
								)}
							</div>
							{!mobileReader && (
								<>
									<CollectionWorkspace layout={collectionLayout} />
									<StateWorkspace />
								</>
							)}
						</>
					)}
				</WorkspaceSurface>
				{!mobileReader &&
					!settingsOpen &&
					!structuredNavigation &&
					composerDocName === focusedDocName &&
					focusedDocName && <ComposerPanelHost />}
			</div>
			{mobileReader && <MobileReadingNavigation />}
			<Popover />
		</div>
	);
}
