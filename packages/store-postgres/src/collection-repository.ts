import type { Collection, CollectionValidator } from "@maket/shared";
import { formatCollectionTemplateIssues } from "@maket/shared";
import type { CollectionRepository } from "@maket/store";
import type { Implementation } from "./implementation.js";
import { NOW_SECONDS, type Session, type TenantScope } from "./session.js";

interface CollectionRow {
	name: string;
	description: string | null;
	schema: Collection["schema"];
}

interface MemberRow {
	id: string;
	position: number;
	data: Record<string, unknown>;
}

export function createCollectionRepository(
	scope: TenantScope,
	validator: CollectionValidator,
): Implementation<CollectionRepository> {
	const sql = {
		upsert: `
      INSERT INTO maket.collections (tenant_id, name, description, schema, created_at, updated_at)
      VALUES ($1, $2, $3, $4, ${NOW_SECONDS}, ${NOW_SECONDS})
      ON CONFLICT (tenant_id, name) DO UPDATE SET
        description = excluded.description,
        schema      = excluded.schema,
        updated_at  = ${NOW_SECONDS}`,
		deleteMembers: `DELETE FROM maket.collection_rows WHERE ${scope.is()} AND collection_name = $2`,
		insertMember: `
      INSERT INTO maket.collection_rows (tenant_id, collection_name, id, position, data, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, ${NOW_SECONDS}, ${NOW_SECONDS})`,
		all: `SELECT name, description, schema FROM maket.collections
      WHERE ${scope.is()} ORDER BY updated_at ASC, name ASC`,
		one: `SELECT name, description, schema FROM maket.collections WHERE ${scope.is()} AND name = $2`,
		members: `SELECT id, position, data FROM maket.collection_rows
      WHERE ${scope.is()} AND collection_name = $2 ORDER BY position ASC`,
		remove: `DELETE FROM maket.collections WHERE ${scope.is()} AND name = $2`,
	};

	async function withMembers(
		db: Session,
		row: CollectionRow,
	): Promise<Collection> {
		const members = await db.rows<MemberRow>(sql.members, [row.name]);
		return {
			name: row.name,
			description: row.description ?? undefined,
			schema: row.schema,
			members: members.map((member) => ({
				id: member.id,
				position: member.position,
				data: member.data,
			})),
		};
	}

	return {
		async saveCollection(db, c) {
			const issues = validator.validateCollection(c);
			if (issues.length > 0)
				throw new Error(formatCollectionTemplateIssues(issues));
			await db.run(sql.upsert, [
				c.name,
				c.description ?? null,
				JSON.stringify(c.schema),
			]);
			await db.run(sql.deleteMembers, [c.name]);
			for (const member of c.members)
				await db.run(sql.insertMember, [
					c.name,
					member.id,
					member.position,
					JSON.stringify(member.data),
				]);
		},
		async loadAllCollections(db) {
			const collections: Collection[] = [];
			for (const row of await db.rows<CollectionRow>(sql.all))
				collections.push(await withMembers(db, row));
			return collections;
		},
		async loadCollection(db, name) {
			const row = await db.row<CollectionRow>(sql.one, [name]);
			return row ? await withMembers(db, row) : null;
		},
		async deleteCollection(db, name) {
			return (await db.run(sql.remove, [name])) > 0;
		},
	};
}
