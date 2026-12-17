import {
	type Collection,
	type CollectionField,
	type CollectionTemplateIssue,
	listCollectionFields,
} from "@maket/shared";
import {
	AlertTriangle,
	Columns3,
	Copy,
	Database,
	Plus,
	RotateCcw,
	Save,
	Trash2,
	X,
} from "lucide-react";
import {
	type CSSProperties,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type Column,
	DataGrid,
	type RenderCellProps,
	type RenderEditCellProps,
} from "react-data-grid";
import { useShallow } from "zustand/shallow";
import { useT } from "../i18n/useT";
import { collectionIssues } from "../lib/collectionValidator";
import {
	applyPastedTable,
	parseTabularClipboard,
} from "../lib/tabular-clipboard";
import {
	addCollectionField,
	addCollectionRow,
	type CollectionFieldType,
	collectionHasChanged,
	collectionSchemaProperties,
	duplicateCollectionRow,
	removeCollectionField,
	removeCollectionRow,
	sortedCollectionMembers,
	withCollectionFieldRequired,
	withoutCollectionKey,
} from "../store/collectionDraft";
import { previewCursorForPage, useStore } from "../store/useStore";
import { wsSend } from "../store/ws";
import { BottomDock, useBottomDockHeight } from "./BottomDock";
import { CollectionRenderControls } from "./CollectionDataControls";

type SetCollectionDraft = React.Dispatch<React.SetStateAction<Collection>>;
type CollectionEditorView = "data" | "schema";
export type StoreState = ReturnType<typeof useStore.getState>;
export type CollectionWorkspaceLayout =
	| "closed"
	| "split"
	| "expanded-linked"
	| "expanded-data";

const DOCK_HEIGHT_KEYS = {
	split: "maket-collection-height-split",
	expanded: "maket-collection-height-expanded",
} as const;

/** Field types the schema toolbar can create; cells render by declared type. */
type FieldType = CollectionFieldType;
const fieldTypes: readonly FieldType[] = ["string", "number", "boolean"];

/** The table drives the focused page's cursor when that page is bound to
 * this collection — clicking a row moves the shared preview cursor. */
function selectCollectionWorkspaceState(state: StoreState) {
	const focusedCollectionName = state.focusedCollectionName;
	const collection = state.collections.find(
		(item) => item.name === focusedCollectionName,
	);
	const cursor = state.focusedDocName
		? previewCursorForPage(state, state.focusedDocName, state.focusedPageIndex)
		: null;
	const cursorOnThisCollection =
		cursor !== null && cursor.collection === focusedCollectionName;
	return {
		collection,
		collectionDraft: focusedCollectionName
			? (state.collectionDrafts[focusedCollectionName] ?? null)
			: null,
		previewMemberId: cursorOnThisCollection ? cursor.memberId : null,
		cursorDocName: cursorOnThisCollection ? state.focusedDocName : null,
		cursorPageIndex: state.focusedPageIndex,
		readOnly: state.readOnly,
		dataDockMode: state.dataDockMode,
		libraryOpen: state.libraryOpen,
		setFocusedCollection: state.setFocusedCollection,
		setCursorMember: state.setCursorMember,
		setDraftCursorOverride: state.setDraftCursorOverride,
	};
}

export function selectCollectionWorkspaceLayout(
	state: StoreState,
): CollectionWorkspaceLayout {
	if (state.readOnly || !state.focusedCollectionName) return "closed";
	if (state.dataDockMode === "split") return "split";
	const document = state.focusedDocName
		? state.docs.get(state.focusedDocName)
		: null;
	const page = document?.pages[state.focusedPageIndex];
	return page?.collection?.name === state.focusedCollectionName
		? "expanded-linked"
		: "expanded-data";
}

/** Only saved rows exist server-side — a draft-only row cannot become the
 * shared cursor until the collection is saved. */
function isSavedRow(collection: Collection, memberId: string): boolean {
	return collection.members.some((member) => member.id === memberId);
}

/** Bottom dock: zoom-independent, resizable, and shared by web and Electron. */
export function CollectionWorkspace({
	layout: requestedLayout,
}: {
	layout?: CollectionWorkspaceLayout;
} = {}) {
	const t = useT();
	const {
		collection,
		collectionDraft,
		previewMemberId,
		cursorDocName,
		cursorPageIndex,
		readOnly,
		dataDockMode,
		libraryOpen,
		setFocusedCollection,
		setCursorMember,
		setDraftCursorOverride,
	} = useStore(useShallow((state) => selectCollectionWorkspaceState(state)));
	const inferredLayout = useStore(selectCollectionWorkspaceLayout);
	const collections = useStore((state) => state.collections);
	const layout = requestedLayout ?? inferredLayout;
	const dockStorageKey = DOCK_HEIGHT_KEYS[dataDockMode];
	const [height, setHeight] = useBottomDockHeight(
		dockStorageKey,
		dataDockMode === "expanded" ? expandedDockHeight() : splitDockHeight(),
	);
	const [editorView, setEditorView] = useState<{
		collectionName: string | null;
		view: CollectionEditorView;
	}>({ collectionName: null, view: "data" });
	const [manuallySizedDockKey, setManuallySizedDockKey] = useState<
		string | null
	>(() =>
		localStorage.getItem(dockStorageKey) !== null ? dockStorageKey : null,
	);
	useEffect(() => {
		setManuallySizedDockKey(
			localStorage.getItem(dockStorageKey) !== null ? dockStorageKey : null,
		);
	}, [dockStorageKey]);

	if (!collection || readOnly || layout === "closed") return null;
	const activeView =
		editorView.collectionName === collection.name ? editorView.view : "data";
	const visibleDraft = collectionDraft ?? collection;
	const naturalHeight = collectionDockNaturalHeight(
		activeView,
		visibleDraft,
		collections,
	);
	const dockHeight =
		manuallySizedDockKey === dockStorageKey
			? height
			: Math.min(height, naturalHeight);
	const resizeDock = (nextHeight: number) => {
		setManuallySizedDockKey(dockStorageKey);
		setHeight(nextHeight);
	};
	const selectMember = (memberId: string) => {
		if (!cursorDocName) return;
		if (isSavedRow(collection, memberId)) {
			setDraftCursorOverride(cursorDocName, cursorPageIndex, null);
			setCursorMember(cursorDocName, cursorPageIndex, memberId);
			return;
		}
		setDraftCursorOverride(cursorDocName, cursorPageIndex, memberId);
	};

	return (
		<BottomDock
			data-collection-dock
			data-collection-layout={layout}
			height={layout === "expanded-data" ? "100%" : dockHeight}
			style={
				{
					"--collection-header-leading-clearance":
						layout === "expanded-data" && libraryOpen ? "2rem" : "0rem",
				} as CSSProperties
			}
			resize={
				layout === "expanded-data"
					? undefined
					: {
							height: dockHeight,
							setHeight: resizeDock,
							storageKey: dockStorageKey,
							label: t("resize_collection_panel"),
						}
			}
			className={layout === "expanded-data" ? "min-h-0 flex-1" : "shrink-0"}
		>
			<CollectionEditor
				key={collection.name}
				model={{
					collection,
					initialDraft: visibleDraft,
					previewMemberId,
					activeView,
				}}
				actions={{
					close: () => setFocusedCollection(null),
					selectMember,
					setView: (view) =>
						setEditorView({ collectionName: collection.name, view }),
				}}
			/>
		</BottomDock>
	);
}

function splitDockHeight(): number {
	return Math.max(220, Math.min(340, Math.round(window.innerHeight * 0.34)));
}

function expandedDockHeight(): number {
	return Math.max(360, Math.min(620, Math.round(window.innerHeight * 0.68)));
}

function collectionDockNaturalHeight(
	view: CollectionEditorView,
	collection: Collection,
	collections: readonly Collection[],
): number {
	const fixedChromeHeight = 88;
	const issueHeight =
		collectionIssues(collection, collections).length > 0 ? 36 : 0;
	const contentHeight =
		view === "data"
			? 32 + Math.max(1, collection.members.length) * 32
			: 76 + Math.max(1, listCollectionFields(collection).length) * 48;
	return Math.max(180, fixedChromeHeight + issueHeight + contentHeight);
}

interface CollectionEditorProps {
	model: {
		collection: Collection;
		initialDraft: Collection;
		previewMemberId: string | null;
		activeView: CollectionEditorView;
	};
	actions: {
		close: () => void;
		selectMember: (memberId: string) => void;
		setView: (view: CollectionEditorView) => void;
	};
}

function CollectionEditor(props: CollectionEditorProps) {
	const { collection, initialDraft, previewMemberId, activeView } = props.model;
	const { close, selectMember, setView } = props.actions;
	const [draft, setDraftState] = useState(initialDraft);
	const setCollectionDraft = useStore((s) => s.setCollectionDraft);
	const collections = useStore((s) => s.collections);
	const clearCollectionDraft = useStore((s) => s.clearCollectionDraft);
	const setDraft = useCallback<SetCollectionDraft>(
		(action) => {
			setDraftState((current) => {
				const next = typeof action === "function" ? action(current) : action;
				setCollectionDraft(next);
				return next;
			});
		},
		[setCollectionDraft],
	);
	const fields = useMemo(() => listCollectionFields(draft), [draft]);
	const members = useMemo(() => sortedCollectionMembers(draft), [draft]);
	const savedMemberIds = useMemo(
		() => new Set(collection.members.map((member) => member.id)),
		[collection],
	);
	const issues = useMemo(
		() => collectionIssues(draft, collections),
		[draft, collections],
	);
	const dirty = useMemo(
		() => collectionHasChanged(collection, draft),
		[collection, draft],
	);
	const canSave = dirty && issues.length === 0;

	useEffect(() => {
		setDraftState(initialDraft);
	}, [initialDraft]);

	return (
		<div className="flex min-h-0 flex-col overflow-hidden">
			<CollectionEditorHeader draft={draft} close={close} />
			{issues.length > 0 && <ValidationIssues issues={issues} />}
			<CollectionEditorToolbar
				model={{ draft, dirty, canSave, activeView }}
				actions={{
					setView,
					addRow: () => setDraft(addCollectionRow(draft, fields)),
					reset: () => {
						clearCollectionDraft(collection.name);
						setDraftState(collection);
					},
				}}
			/>
			{activeView === "data" ? (
				<CollectionGrid
					draft={draft}
					fields={fields}
					members={members}
					savedMemberIds={savedMemberIds}
					previewMemberId={previewMemberId}
					setDraft={setDraft}
					onSelectMember={selectMember}
				/>
			) : (
				<div className="flex min-h-0 flex-1 flex-col">
					<SchemaToolbar draft={draft} setDraft={setDraft} />
					<SchemaFieldList draft={draft} fields={fields} setDraft={setDraft} />
				</div>
			)}
		</div>
	);
}

function CollectionEditorHeader({
	draft,
	close,
}: {
	draft: Collection;
	close: () => void;
}) {
	const t = useT();
	return (
		<header
			data-collection-editor-header
			className="flex h-12 items-center gap-3 border-b border-border pr-3"
			style={{
				paddingInlineStart:
					"calc(0.75rem + var(--collection-header-leading-clearance, 0rem))",
			}}
		>
			<span
				className="text-sm font-bold text-text-1 truncate shrink-0 max-w-44"
				title={draft.name}
			>
				{draft.name}
			</span>
			<CollectionRenderControls />
			<div className="min-w-0 flex-1" />
			<div className="flex items-center gap-0.5 shrink-0">
				<button
					type="button"
					title={t("close")}
					aria-label={t("close")}
					onClick={close}
					className="flex h-7 w-7 items-center justify-center rounded-sm text-text-3 transition-colors hover:bg-input hover:text-text-1"
				>
					<X size={13} />
				</button>
			</div>
		</header>
	);
}

function CollectionEditorToolbar({
	model,
	actions,
}: {
	model: {
		draft: Collection;
		dirty: boolean;
		canSave: boolean;
		activeView: "data" | "schema";
	};
	actions: {
		setView: (view: "data" | "schema") => void;
		addRow: () => void;
		reset: () => void;
	};
}) {
	const { draft, dirty, canSave, activeView } = model;
	const t = useT();
	return (
		<div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-input/15 px-3">
			<div
				role="tablist"
				aria-label={t("collection_editor_view")}
				className="flex shrink-0 items-center rounded-sm border border-border bg-panel p-0.5"
			>
				<EditorViewButton
					active={activeView === "data"}
					label={t("collection_data")}
					onClick={() => actions.setView("data")}
					icon={<Database size={13} />}
				/>
				<EditorViewButton
					active={activeView === "schema"}
					label={t("collection_schema")}
					onClick={() => actions.setView("schema")}
					icon={<Columns3 size={13} />}
				/>
			</div>
			<div className="min-w-0 flex-1" />
			{activeView === "data" && (
				<button
					type="button"
					title={t("collection_add_row")}
					aria-label={t("collection_add_row")}
					onClick={actions.addRow}
					className="flex h-7 items-center gap-1.5 rounded-sm px-2 text-xs font-semibold text-text-2 transition-colors hover:bg-panel hover:text-text-1"
				>
					<Plus size={13} />
					<span>{t("collection_add_row")}</span>
				</button>
			)}
			<button
				type="button"
				title={t("collection_reset_changes")}
				aria-label={t("collection_reset_changes")}
				disabled={!dirty}
				onClick={actions.reset}
				className="flex h-7 w-7 items-center justify-center rounded-sm text-text-3 transition-colors hover:bg-panel hover:text-text-1 disabled:opacity-30"
			>
				<RotateCcw size={13} />
			</button>
			<button
				type="button"
				title={`${t("save")} — ${t("collection_draft_export_note")}`}
				aria-label={t("save")}
				disabled={!canSave}
				onClick={() => wsSend({ type: "collection_save", collection: draft })}
				className="flex h-7 items-center gap-1.5 rounded-sm bg-accent px-2 text-xs font-semibold text-accent-contrast transition-opacity hover:opacity-90 disabled:opacity-30"
			>
				<Save size={13} />
				<span>{t("save")}</span>
			</button>
		</div>
	);
}

function EditorViewButton({
	active,
	label,
	icon,
	onClick,
}: {
	active: boolean;
	label: string;
	icon: React.ReactNode;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			role="tab"
			aria-selected={active}
			aria-label={label}
			title={label}
			onClick={onClick}
			className={`flex h-6 items-center gap-1 rounded-[2px] px-2 text-2xs font-semibold transition-colors ${
				active
					? "bg-panel text-text-1 shadow-xs"
					: "text-text-3 hover:text-text-1"
			}`}
		>
			{icon}
			<span>{label}</span>
		</button>
	);
}

function SchemaToolbar({
	draft,
	setDraft,
}: {
	draft: Collection;
	setDraft: SetCollectionDraft;
}) {
	const t = useT();
	const [fieldName, setFieldName] = useState("");
	const [fieldError, setFieldError] = useState("");
	const [fieldType, setFieldType] = useState<FieldType>("string");
	useEffect(() => setFieldError(""), [draft.schema.properties]);
	const submitField = () => {
		const result = addCollectionField(draft, fieldName, fieldType);
		if (!result.ok) {
			setFieldError(
				result.reason === "invalid"
					? t("collection_field_invalid")
					: t("collection_field_duplicate"),
			);
			return;
		}
		setDraft(result.collection);
		setFieldName("");
		setFieldError("");
	};
	return (
		<div className="flex items-center gap-2 border-b border-border bg-input/20 px-3 py-2">
			<input
				value={draft.description ?? ""}
				onChange={(event) => updateDescription(event.target.value, setDraft)}
				placeholder={t("collection_description_placeholder")}
				title={draft.description ?? ""}
				className="h-7 min-w-36 flex-1 rounded-sm border border-border bg-panel px-2 text-xs text-text-2 outline-hidden focus:ring-2 focus:ring-accent/25"
			/>
			<div className="flex items-center gap-1.5 min-w-0">
				<Columns3
					size={13}
					className="text-text-3 shrink-0"
					aria-label={t("collection_schema")}
				/>
				<input
					value={fieldName}
					onChange={(event) => {
						setFieldName(event.target.value);
						setFieldError("");
					}}
					onKeyDown={(event) => {
						if (
							event.key === "Enter" &&
							!event.nativeEvent.isComposing &&
							event.keyCode !== 229
						) {
							submitField();
						}
					}}
					placeholder={t("collection_new_field_placeholder")}
					className="w-32 h-7 bg-panel rounded-md px-2 text-xs text-text-1 outline-hidden focus:ring-2 focus:ring-accent/25"
				/>
				<FieldTypeSelect value={fieldType} onChange={setFieldType} />
				<button
					type="button"
					title={t("collection_add_field")}
					aria-label={t("collection_add_field")}
					onClick={submitField}
					className="w-7 h-7 rounded-md flex items-center justify-center text-text-2 hover:bg-panel transition-colors"
				>
					<Plus size={13} />
				</button>
				{fieldError && (
					<span className="text-2xs text-danger truncate">{fieldError}</span>
				)}
			</div>
		</div>
	);
}

function FieldTypeSelect({
	value,
	onChange,
}: {
	value: FieldType;
	onChange: (type: FieldType) => void;
}) {
	const t = useT();
	const typeLabels: Record<FieldType, string> = {
		string: t("collection_type_string"),
		number: t("collection_type_number"),
		boolean: t("collection_type_boolean"),
	};
	return (
		<select
			value={value}
			title={t("collection_field_type")}
			aria-label={t("collection_field_type")}
			onChange={(event) => onChange(event.target.value as FieldType)}
			className="h-7 bg-panel rounded-md px-1.5 text-xs text-text-2 outline-hidden focus:ring-2 focus:ring-accent/25"
		>
			{fieldTypes.map((type) => (
				<option key={type} value={type}>
					{typeLabels[type]}
				</option>
			))}
		</select>
	);
}

type CollectionMember = Collection["members"][number];

// code-moniker: ignore[maket-hygiene-limits-callable-size]
// The grid columns, keyboard clipboard contract, and editable cell renderers
// stay together because react-data-grid exposes them as one cohesive adapter.
function CollectionGrid({
	draft,
	fields,
	members,
	savedMemberIds,
	previewMemberId,
	setDraft,
	onSelectMember,
}: {
	draft: Collection;
	fields: CollectionField[];
	members: CollectionMember[];
	savedMemberIds: ReadonlySet<string>;
	previewMemberId: string | null;
	setDraft: SetCollectionDraft;
	onSelectMember: (memberId: string) => void;
}) {
	const t = useT();
	const activeCell = useRef<{ memberId: string; fieldKey: string } | null>(
		null,
	);
	const columns = useMemo<Column<CollectionMember>[]>(
		() => [
			{
				key: "__row__",
				name: "#",
				width: 48,
				minWidth: 48,
				maxWidth: 48,
				frozen: true,
				renderCell: ({ row, rowIdx }) => (
					<button
						type="button"
						title={
							savedMemberIds.has(row.id)
								? t("collection_preview_row")
								: t("collection_row_unsaved")
						}
						onClick={() => onSelectMember(row.id)}
						className={`mx-auto flex h-5 min-w-5 items-center justify-center rounded px-1 text-2xs font-bold ${
							row.id === previewMemberId
								? "bg-accent text-accent-contrast"
								: savedMemberIds.has(row.id)
									? "bg-input text-text-3"
									: "border border-dashed border-accent text-accent"
						}`}
					>
						{rowIdx + 1}
					</button>
				),
			},
			...fields.map(
				(field): Column<CollectionMember> => ({
					key: field.key,
					name: (
						<span title={`${field.key} · ${field.type}`}>
							<span className="font-mono font-semibold">{field.key}</span>{" "}
							<span className="font-normal text-text-3">
								{field.type.slice(0, 3)}
							</span>
						</span>
					),
					minWidth: 120,
					width: "minmax(140px, 1fr)",
					resizable: true,
					editable: true,
					renderCell: (props) => (
						<CollectionGridValue {...props} field={field} />
					),
					renderEditCell: (props) => (
						<CollectionGridEditor
							{...props}
							field={field}
							options={enumOptions(draft, field.key)}
						/>
					),
				}),
			),
			{
				key: "__actions__",
				name: "",
				width: 70,
				minWidth: 70,
				maxWidth: 70,
				renderCell: ({ row }) => (
					<div className="flex h-full items-center justify-center gap-1">
						<button
							type="button"
							title={t("collection_duplicate_row")}
							aria-label={t("collection_duplicate_row")}
							onClick={() => duplicateRow(row.id, setDraft)}
							className="flex h-6 w-6 items-center justify-center rounded-sm text-text-3 transition-colors hover:bg-input hover:text-text-1"
						>
							<Copy size={12} />
						</button>
						<button
							type="button"
							title={t("collection_delete_row")}
							aria-label={t("collection_delete_row")}
							onClick={() => removeRow(row.id, setDraft)}
							className="flex h-6 w-6 items-center justify-center rounded-sm text-text-3 transition-colors hover:bg-danger-soft hover:text-danger"
						>
							<Trash2 size={12} />
						</button>
					</div>
				),
			},
		],
		[
			draft,
			fields,
			onSelectMember,
			previewMemberId,
			savedMemberIds,
			setDraft,
			t,
		],
	);

	return (
		<div
			className="min-h-0 flex-1"
			onPasteCapture={(event) => {
				const target = activeCell.current;
				if (!target) return;
				const pasted = parseTabularClipboard(
					event.clipboardData.getData("text/plain"),
				);
				if (pasted.length === 0) return;
				event.preventDefault();
				event.stopPropagation();
				setDraft((current) => applyPastedTable(current, target, pasted));
			}}
		>
			<DataGrid
				aria-label={t("collection_data_grid")}
				className="maket-collection-grid h-full"
				columns={columns}
				rows={members}
				rowKeyGetter={(row) => row.id}
				rowHeight={32}
				headerRowHeight={32}
				onRowsChange={(rows) =>
					setDraft((current) => ({
						...current,
						members: rows.map((member, position) => ({
							...member,
							position,
						})),
					}))
				}
				onActivePositionChange={({ row, column }) => {
					if (!row) return;
					onSelectMember(row.id);
					if (!column || column.key.startsWith("__")) return;
					activeCell.current = { memberId: row.id, fieldKey: column.key };
				}}
				onCellCopy={({ row, column }, event) => {
					if (column.key.startsWith("__")) return;
					event.clipboardData.setData(
						"text/plain",
						String(row.data[column.key] ?? ""),
					);
					event.preventDefault();
				}}
				rowClass={(row) =>
					row.id === previewMemberId ? "maket-collection-grid-row-active" : ""
				}
				renderers={{
					noRowsFallback: (
						<div className="flex h-full items-center justify-center text-xs text-text-3">
							{t("collection_empty_rows")}
						</div>
					),
				}}
			/>
		</div>
	);
}

function CollectionGridValue({
	row,
	field,
}: RenderCellProps<CollectionMember> & { field: CollectionField }) {
	const value = row.data[field.key];
	if (field.type === "boolean") {
		return <span className="text-text-2">{value === true ? "✓" : ""}</span>;
	}
	return <span className="truncate">{String(value ?? "")}</span>;
}

function CollectionGridEditor({
	row,
	field,
	options,
	onRowChange,
	onClose,
}: RenderEditCellProps<CollectionMember> & {
	field: CollectionField;
	options: string[] | null;
}) {
	const value = row.data[field.key];
	const focusEditor = useCallback(
		(element: HTMLInputElement | HTMLSelectElement | null) => element?.focus(),
		[],
	);
	const commit = (nextValue: unknown, close = false) => {
		onRowChange(withMemberValue(row, field.key, nextValue), close);
	};
	if (options) {
		const raw = value === undefined ? "" : String(value ?? "");
		return (
			<select
				ref={focusEditor}
				value={raw}
				onChange={(event) => {
					commit(event.target.value || undefined, true);
					onClose(true);
				}}
				className="h-full w-full border-0 bg-panel px-2 text-xs text-text-1 outline-hidden"
			>
				{(!field.required || raw === "") && <option value="">—</option>}
				{raw !== "" && !options.includes(raw) && (
					<option value={raw}>{raw}</option>
				)}
				{options.map((option) => (
					<option key={option} value={option}>
						{option}
					</option>
				))}
			</select>
		);
	}
	if (field.type === "boolean") {
		return (
			<label className="flex h-full items-center justify-center bg-panel">
				<input
					ref={focusEditor}
					type="checkbox"
					checked={value === true}
					onChange={(event) => commit(event.target.checked)}
					onBlur={() => onClose(true)}
					className="h-4 w-4 accent-accent"
				/>
			</label>
		);
	}
	const numeric = field.type === "number" || field.type === "integer";
	return (
		<input
			ref={focusEditor}
			type={numeric ? "number" : "text"}
			step={field.type === "integer" ? 1 : "any"}
			value={String(value ?? "")}
			onChange={(event) => {
				const raw = event.target.value;
				commit(
					numeric
						? raw === ""
							? field.required
								? ""
								: undefined
							: Number(raw)
						: raw,
				);
			}}
			onBlur={() => onClose(true)}
			className="h-full w-full border-0 bg-panel px-2 text-xs text-text-1 outline-hidden"
		/>
	);
}

function withMemberValue(
	member: CollectionMember,
	key: string,
	value: unknown,
): CollectionMember {
	return {
		...member,
		data:
			value === undefined
				? withoutCollectionKey(member.data, key)
				: { ...member.data, [key]: value },
	};
}

function enumOptions(collection: Collection, key: string): string[] | null {
	const property = collectionSchemaProperties(collection)[key];
	if (!property || typeof property !== "object") return null;
	const values = (property as { enum?: unknown }).enum;
	if (!Array.isArray(values)) return null;
	const options = values.filter(
		(item): item is string => typeof item === "string",
	);
	return options.length > 0 ? options : null;
}

function SchemaFieldList({
	fields,
	draft,
	setDraft,
}: {
	fields: CollectionField[];
	draft: Collection;
	setDraft: SetCollectionDraft;
}) {
	const t = useT();
	return (
		<div className="min-h-0 flex-1 overflow-auto">
			<table className="w-full border-collapse text-xs">
				<thead className="sticky top-0 border-b border-border bg-panel text-left text-2xs font-semibold text-text-3">
					<tr>
						<th className="px-3 py-2">{t("collection_schema_field")}</th>
						<th className="w-40 px-3 py-2">{t("collection_field_type")}</th>
						<th className="w-28 px-3 py-2">{t("collection_required")}</th>
						<th className="w-12 px-2 py-2" />
					</tr>
				</thead>
				<tbody>
					{fields.map((field) => (
						<tr key={field.key} className="border-b border-border/70">
							<td className="px-3 py-2">
								<div className="font-mono font-semibold text-text-1">
									{field.key}
								</div>
								<div className="text-2xs text-text-3">{field.title}</div>
							</td>
							<td className="px-3 py-2 text-text-2">{field.type}</td>
							<td className="px-3 py-2">
								<input
									type="checkbox"
									checked={field.required}
									aria-label={`${t("collection_required")} ${field.key}`}
									onChange={(event) =>
										setDraft(
											withCollectionFieldRequired(
												draft,
												field.key,
												event.target.checked,
											),
										)
									}
									className="h-3.5 w-3.5 accent-accent"
								/>
							</td>
							<td className="px-2 py-2 text-right">
								<button
									type="button"
									title={`${t("collection_delete_field")} — ${field.key}`}
									aria-label={`${t("collection_delete_field")} — ${field.key}`}
									onClick={() =>
										setDraft(removeCollectionField(draft, field.key))
									}
									className="inline-flex h-6 w-6 items-center justify-center rounded text-text-3 transition-colors hover:bg-input hover:text-danger"
								>
									<Trash2 size={12} />
								</button>
							</td>
						</tr>
					))}
					{fields.length === 0 && (
						<tr>
							<td colSpan={4} className="px-3 py-6 text-center text-text-3">
								{t("collection_no_fields")}
							</td>
						</tr>
					)}
				</tbody>
			</table>
		</div>
	);
}

function ValidationIssues({ issues }: { issues: CollectionTemplateIssue[] }) {
	const t = useT();
	return (
		<div className="flex items-start gap-1.5 px-2.5 py-1.5 border-b border-danger/30 bg-danger/10 text-danger">
			<AlertTriangle size={13} className="mt-0.5 shrink-0" />
			<div className="space-y-0.5 text-2xs">
				{issues.map((issue, index) => (
					<div key={`${issue.code}-${issue.field ?? issue.memberId ?? index}`}>
						{validationIssueText(issue, t)}
					</div>
				))}
			</div>
		</div>
	);
}

function validationIssueText(
	issue: CollectionTemplateIssue,
	t: ReturnType<typeof useT>,
): string {
	if (issue.code === "invalidSchema") {
		return t("collection_issue_invalid_schema", { message: issue.message });
	}
	if (issue.code === "invalidField") {
		return t("collection_issue_invalid_field", { field: issue.field ?? "" });
	}
	if (issue.code === "invalidMember") {
		return t("collection_issue_invalid_member", {
			member: issue.memberId ?? "",
		});
	}
	if (issue.code === "unknownCollectionField") {
		return t("collection_issue_unknown_field", { field: issue.field ?? "" });
	}
	return validationTemplateIssueText(issue, t);
}

function validationTemplateIssueText(
	issue: CollectionTemplateIssue,
	t: ReturnType<typeof useT>,
): string {
	if (issue.code === "unknownGeneratedValue") {
		return t("collection_issue_unknown_generated", {
			placeholder: issue.placeholder ?? "",
		});
	}
	if (issue.code === "malformedPlaceholder") {
		return t("collection_issue_malformed_placeholder", {
			placeholder: issue.placeholder ?? "",
		});
	}
	if (issue.code === "placeholderInAttribute") {
		return t("collection_issue_placeholder_attribute");
	}
	if (issue.code === "unsupportedCollectionField") {
		return t("collection_issue_unsupported_field", {
			field: issue.field ?? "",
		});
	}
	if (issue.code === "unsupportedTemplateFeature") {
		return t("collection_issue_unsupported_template", {
			placeholder: issue.placeholder ?? "",
		});
	}
	return issue.message;
}

function updateDescription(
	description: string,
	setDraft: SetCollectionDraft,
): void {
	setDraft((current) => ({ ...current, description }));
}

function removeRow(memberId: string, setDraft: SetCollectionDraft): void {
	setDraft((current) => removeCollectionRow(current, memberId));
}

function duplicateRow(memberId: string, setDraft: SetCollectionDraft): void {
	setDraft((current) => duplicateCollectionRow(current, memberId));
}
