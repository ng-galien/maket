import type {
	StructuredWorkspaceDataSchema,
	StructuredWorkspaceDataSource,
	StructuredWorkspaceDefinition,
	StructuredWorkspaceItemReference,
	StructuredWorkspaceRepresentationSchema,
} from "@maket/shared";
import type {
	StoredStructuredWorkspaceItem,
	StructuredWorkspaceRepository,
} from "@maket/store";
import type { Implementation } from "./implementation.js";
import { queryIndex } from "./query-index.js";
import type { Session, TenantScope } from "./session.js";
import { queryStoredItems } from "./structured-workspace-item-query.js";
import { workspaceStatements } from "./structured-workspace-statements.js";

interface WorkspaceRow {
	id: string;
	name: string;
	description: string | null;
	data_schema: StructuredWorkspaceDataSchema;
	data_source: StructuredWorkspaceDataSource | null;
	representation_schema: StructuredWorkspaceRepresentationSchema;
	revision: string;
	created_at: string;
	updated_at: string;
}

interface ItemRow {
	id: string;
	sequence: string;
	collection_id: string;
	binding_id: string;
	document_id: string;
	document_name: string;
}

interface StoredItemRow extends ItemRow {
	data: string | null;
	revision: string;
}

type Statements = ReturnType<typeof workspaceStatements>;

/** Item data as it is stored, and the query index of exactly that text. */
function storedData(data: Record<string, unknown>): [string, string] {
	const text = JSON.stringify(data);
	return [text, JSON.stringify(queryIndex(JSON.parse(text)))];
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The PostgreSQL repository coordinates the aggregate rows of one workspace.
export function createStructuredWorkspaceRepository(
	scope: TenantScope,
): Implementation<StructuredWorkspaceRepository> {
	const sql = workspaceStatements(scope);
	const item = (db: Session, workspaceId: string, itemId: string) =>
		db.row<StoredItemRow>(sql.itemSelectOne, [workspaceId, itemId]);
	return {
		async createStructuredWorkspace(db, workspace) {
			await db.run(sql.workspaceInsert, [
				workspace.id,
				workspace.name,
				workspace.description ?? null,
				JSON.stringify(workspace.dataSchema),
				JSON.stringify(workspace.representationSchema),
				workspace.dataSource ? JSON.stringify(workspace.dataSource) : null,
			]);
			return await requiredWorkspace(db, sql, workspace.name);
		},
		async loadStructuredWorkspace(db, reference) {
			const row = await db.row<WorkspaceRow>(sql.workspaceSelectOne, [
				reference,
			]);
			return row ? await workspaceFromRow(db, sql, row) : null;
		},
		async loadAllStructuredWorkspaces(db) {
			const workspaces: StructuredWorkspaceDefinition[] = [];
			for (const row of await db.rows<WorkspaceRow>(sql.workspaceSelectAll))
				workspaces.push(await workspaceFromRow(db, sql, row));
			return workspaces;
		},
		async loadOpenedStructuredWorkspaceItems(db, workspaceId) {
			const rows = await db.rows<
				ItemRow & {
					pinned_at: string | null;
					locked: boolean;
					owner_workspace: string | null;
					owner_item: string | null;
				}
			>(sql.itemsOpened, [workspaceId]);
			return rows.map((row) => ({
				...itemFromRow(row),
				pinnedAt: row.pinned_at,
				locked: row.locked === true,
				owner: { workspaceId: row.owner_workspace, itemId: row.owner_item },
			}));
		},
		async loadStructuredWorkspaceItemNameConflicts(db, workspaceId) {
			const rows = await db.rows<ItemRow & { holder: string }>(
				sql.itemNameConflicts,
				[workspaceId],
			);
			return rows.map((row) => ({
				item: itemFromRow(row),
				holder: row.holder,
			}));
		},
		async loadLockedStructuredWorkspaceDocument(db, workspaceId) {
			return (
				(await db.row<{ name: string }>(sql.lockedDocument, [workspaceId]))
					?.name ?? null
			);
		},
		async loadStructuredWorkspaceItem(db, workspaceId, itemId) {
			const row = await item(db, workspaceId, itemId);
			return row ? storedItemFromRow(row) : null;
		},
		async loadStructuredWorkspaceItemBatch(db, query) {
			return await queryStoredItems(db, scope, query);
		},
		async loadStructuredWorkspaceItemByDocumentName(db, documentName) {
			const row = await db.row<StoredItemRow & { workspace_id: string }>(
				sql.itemSelectByDocumentName,
				[documentName],
			);
			return row
				? { workspaceId: row.workspace_id, item: storedItemFromRow(row) }
				: null;
		},
		async updateStructuredWorkspace(
			db,
			reference,
			expectedRevision,
			dataSchema,
			representationSchema,
			dataSource,
		) {
			const current = await db.row<WorkspaceRow>(sql.workspaceSelectOne, [
				reference,
			]);
			if (!current)
				throw new Error(`Structured Workspace "${reference}" not found.`);
			const changed = await db.run(sql.workspaceUpdate, [
				current.id,
				expectedRevision,
				dataSource === undefined
					? current.data_source === null
						? null
						: JSON.stringify(current.data_source)
					: JSON.stringify(dataSource),
				JSON.stringify(dataSchema),
				JSON.stringify(representationSchema),
			]);
			if (changed === 0)
				throw new Error(
					`Structured Workspace revision conflict: expected ${expectedRevision}, current ${current.revision}.`,
				);
			return await requiredWorkspace(db, sql, current.id);
		},
		async renameStructuredWorkspace(
			db,
			workspaceId,
			newName,
			expectedRevision,
			documentRenames,
		) {
			return await renameWorkspace(db, sql, {
				workspaceId,
				newName,
				expectedRevision,
				documentRenames,
			});
		},
		async deleteStructuredWorkspaceCascade(db, workspaceId) {
			const documents = await db.rows<{ id: string; name: string }>(
				sql.ownedDocumentsSelect,
				[workspaceId],
			);
			await db.run(sql.ownedDocumentsDelete, [workspaceId]);
			await db.run(sql.workspaceDelete, [workspaceId]);
			return documents;
		},
		async addStructuredWorkspaceItem(db, workspaceId, newItem) {
			const next = await db.row<{ last: string }>(sql.itemNextSequence, [
				workspaceId,
				newItem.collectionId,
			]);
			if (!next)
				throw new Error(
					`No sequence for collection "${newItem.collectionId}".`,
				);
			await db.run(sql.itemInsert, [
				workspaceId,
				newItem.id,
				next.last,
				newItem.collectionId,
				newItem.bindingId,
				newItem.documentId,
				newItem.documentName,
				...storedData(newItem.data),
				newItem.revision ?? 1,
			]);
			return requiredItem(await item(db, workspaceId, newItem.id), newItem.id);
		},
		async putStructuredWorkspaceItem(
			db,
			workspaceId,
			itemId,
			expectedRevision,
			data,
		) {
			const changed = await db.run(sql.itemUpdate, [
				workspaceId,
				itemId,
				expectedRevision,
				...storedData(data),
			]);
			const current = await item(db, workspaceId, itemId);
			if (changed === 0)
				return {
					written: false,
					current: current ? storedItemFromRow(current) : null,
				};
			return { written: true, item: requiredItem(current, itemId) };
		},
		async deleteStructuredWorkspaceItem(
			db,
			workspaceId,
			itemId,
			expectedRevision,
		) {
			return (
				(await db.run(sql.itemDelete, [
					workspaceId,
					itemId,
					expectedRevision ?? null,
				])) > 0
			);
		},
	};
}

async function renameWorkspace(
	db: Session,
	sql: Statements,
	rename: {
		workspaceId: string;
		newName: string;
		expectedRevision: number;
		documentRenames: Array<{ id: string; newName: string }>;
	},
) {
	await db.exec("SET CONSTRAINTS ALL DEFERRED");
	const renamedDocuments: Array<{
		id: string;
		oldName: string;
		newName: string;
	}> = [];
	for (const { id, newName } of rename.documentRenames) {
		const source = await db.row<{ id: string; name: string }>(
			sql.documentSelectById,
			[id],
		);
		if (!source) throw new Error(`Workspace document "${id}" not found.`);
		const collision = await db.row<{ id: string }>(sql.documentSelectByName, [
			newName,
		]);
		if (collision && collision.id !== id)
			throw new Error(`Document "${newName}" already exists.`);
		renamedDocuments.push({ id, oldName: source.name, newName });
	}
	const changed = await db.run(sql.workspaceRename, [
		rename.workspaceId,
		rename.newName,
		rename.expectedRevision,
	]);
	if (changed === 0) {
		const current = await db.row<WorkspaceRow>(sql.workspaceSelectOne, [
			rename.workspaceId,
		]);
		if (!current)
			throw new Error(
				`Structured Workspace "${rename.workspaceId}" not found.`,
			);
		throw new Error(
			`Structured Workspace revision conflict: expected ${rename.expectedRevision}, current ${current.revision}.`,
		);
	}
	await db.run(sql.ownedDocumentsMove, [
		rename.workspaceId,
		`Structured Workspaces/${rename.newName}`,
	]);
	for (const document of renamedDocuments) {
		if (document.oldName === document.newName) continue;
		await db.run(sql.documentRenameById, [document.id, document.newName]);
		await db.run(sql.pageRenameDocument, [document.oldName, document.newName]);
	}
	return {
		workspace: await requiredWorkspace(db, sql, rename.workspaceId),
		renamedDocuments,
	};
}

async function requiredWorkspace(
	db: Session,
	sql: Statements,
	reference: string,
): Promise<StructuredWorkspaceDefinition> {
	const row = await db.row<WorkspaceRow>(sql.workspaceSelectOne, [reference]);
	if (!row)
		throw new Error(`Structured Workspace "${reference}" was not persisted.`);
	return await workspaceFromRow(db, sql, row);
}

async function workspaceFromRow(
	db: Session,
	sql: Statements,
	row: WorkspaceRow,
): Promise<StructuredWorkspaceDefinition> {
	const itemCounts: Record<string, number> = Object.fromEntries(
		Object.keys(row.representation_schema.collections ?? {}).map((id) => [
			id,
			0,
		]),
	);
	for (const count of await db.rows<{ collection_id: string; count: string }>(
		sql.itemCounts,
		[row.id],
	))
		itemCounts[count.collection_id] = Number(count.count);
	return {
		id: row.id,
		name: row.name,
		description: row.description ?? undefined,
		...(row.data_source ? { dataSource: row.data_source } : {}),
		dataSchema: row.data_schema,
		representationSchema: row.representation_schema,
		revision: Number(row.revision),
		itemCounts: row.data_source?.kind === "http" ? {} : itemCounts,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function itemFromRow(row: ItemRow): StructuredWorkspaceItemReference {
	return {
		id: row.id,
		sequence: Number(row.sequence),
		collectionId: row.collection_id,
		bindingId: row.binding_id,
		documentId: row.document_id,
		documentName: row.document_name,
	};
}

function storedItemFromRow(row: StoredItemRow): StoredStructuredWorkspaceItem {
	return {
		...itemFromRow(row),
		data: row.data === null ? null : JSON.parse(row.data),
		revision: Number(row.revision),
	};
}

function requiredItem(
	row: StoredItemRow | undefined,
	itemId: string,
): StoredStructuredWorkspaceItem {
	if (!row) throw new Error(`Item "${itemId}" was not persisted.`);
	return storedItemFromRow(row);
}
