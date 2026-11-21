import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGES = resolve(import.meta.dirname, "../..");
const ROOTS = [
	"shared/src",
	"store/src",
	"store-sqlite/src",
	"store-postgres/src",
	"runtime/src",
	"server/src",
	"server/index.ts",
];
/** Module states kept for the whole process, each with its reason in the
 * code: a validator cache indexed by the whole schema text. */
const ALLOWED = new Set([
	"shared/src/json-schema-validators.ts:compiled",
	// The shutdown flag of the server entry point.
	"server/index.ts:stopping",
]);
const MUTATORS = ["set", "add", "delete", "clear"];

function sources(path: string): string[] {
	const absolute = join(PACKAGES, path);
	if (statSync(absolute).isFile()) return [absolute];
	return readdirSync(absolute, { recursive: true, encoding: "utf-8" })
		.filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
		.filter((file) => !/\.test\.ts$|(^|\/)test-[^/]*\.ts$/.test(file))
		.map((file) => join(absolute, file));
}

/** The module-level declarations of a file that keep a state of the
 * process: a `let`, an Ajv instance, or a Map, Set or WeakMap the file
 * mutates. */
function moduleStates(file: string): string[] {
	return statesOf(readFileSync(file, "utf-8"));
}

function statesOf(text: string): string[] {
	const found: string[] = [];
	for (const match of text.matchAll(
		/^(?:export\s+)?(?:let|var)\s+([A-Za-z_$][\w$]*)/gm,
	))
		if (match[1]) found.push(match[1]);
	for (const match of text.matchAll(
		/^(?:export\s+)?(let|const|var)\s+([A-Za-z_$][\w$]*)\b[^=\n]*=\s*(?:\/\*[^*]*\*\/\s*)?(new\s+([A-Za-z_$][\w$]*))?/gm,
	)) {
		const [, keyword, name, , created] = match;
		if (!name) continue;
		if (keyword === "let" || keyword === "var") continue;
		if (created === "Ajv") {
			found.push(name);
			continue;
		}
		if (created && ["Map", "Set", "WeakMap"].includes(created)) {
			const mutated = MUTATORS.some((method) =>
				new RegExp(`\\b${name}\\.${method}\\(`).test(text),
			);
			if (mutated) found.push(name);
		}
	}
	return found;
}

describe("module states of the packages the server embeds", () => {
	it("keep no library data for the whole process", () => {
		const offenders: string[] = [];
		for (const root of ROOTS)
			for (const file of sources(root))
				for (const name of moduleStates(file)) {
					const key = `${relative(PACKAGES, file)}:${name}`;
					if (!ALLOWED.has(key)) offenders.push(key);
				}
		expect(offenders).toEqual([]);
	});

	it("finds a module-level Ajv instance, let, or mutated Map, and leaves fixed sets", () => {
		expect(
			statesOf(
				[
					"const ajv = new Ajv({ allErrors: true });",
					"let ready = false;",
					"let lazy: string | undefined;",
					"const seen = new Map<string, number>();",
					'const KNOWN = new Set(["a"]);',
					"export function note(key: string) { seen.set(key, 1); }",
				].join("\n"),
			),
		).toEqual(["ready", "lazy", "ajv", "seen"]);
	});
});
