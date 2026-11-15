import type { Charte, CharteRepository } from "@maket/store";
import type { Implementation } from "./implementation.js";
import { NOW_SECONDS, type TenantScope } from "./session.js";

interface CharteRow {
	name: string;
	data: Omit<Charte, "name">;
}

export function createCharteRepository(
	scope: TenantScope,
): Implementation<CharteRepository> {
	const upsert = `
    INSERT INTO maket.chartes (tenant_id, name, data, created_at, updated_at)
    VALUES ($1, $2, $3, ${NOW_SECONDS}, ${NOW_SECONDS})
    ON CONFLICT (tenant_id, name) DO UPDATE SET
      data       = excluded.data,
      updated_at = ${NOW_SECONDS}`;
	const all = `SELECT name, data FROM maket.chartes WHERE ${scope.is()} ORDER BY name ASC`;
	const one = `SELECT name, data FROM maket.chartes WHERE ${scope.is()} AND name = $2`;
	const remove = `DELETE FROM maket.chartes WHERE ${scope.is()} AND name = $2`;
	const charte = (row: CharteRow) =>
		({ name: row.name, ...row.data }) as Charte;
	return {
		async saveCharte(db, c) {
			const { name, ...rest } = c;
			await db.run(upsert, [name, JSON.stringify(rest)]);
		},
		async loadAllChartes(db) {
			return (await db.rows<CharteRow>(all)).map(charte);
		},
		async loadCharte(db, name) {
			const row = await db.row<CharteRow>(one, [name]);
			return row ? charte(row) : null;
		},
		async deleteCharte(db, name) {
			return (await db.run(remove, [name])) > 0;
		},
	};
}
