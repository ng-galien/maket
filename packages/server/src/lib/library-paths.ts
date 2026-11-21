/**
 * library-paths — the files an agent names on a multi-library server: a
 * file of the library's exports, never a path of the server machine.
 *
 * On a single-library server the existing rules stay: an output path is
 * confined to EXPORTS_DIR with its own message, an import may read an
 * absolute path, and answers name the absolute file.
 */

import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Config } from "../services/config.js";
import { resolveSafeOutputPath } from "./safe-output-path.js";

export const REFUSE_IMAGE_PATH =
	"On this Maket server, an image comes from a URL (url=) or from an upload in the Maket application, then filename= registers it; paths of the server machine are refused.";
export const REFUSE_IMPORT_INPUT =
	"On this Maket server, input names a .maket file of this library's exports, for example affiche.maket, or a bundle uploaded in the Maket application; paths of the server machine are refused.";
export const REFUSE_EXPORT_OUTPUT =
	"On this Maket server, output names a file of this library's exports, for example affiche.maket; paths of the server machine are refused.";
export const REFUSE_SNAPSHOT_PATH =
	"On this Maket server, path names a file of this library's exports, for example affiche.png; paths of the server machine are refused.";

/** Whether the server serves several libraries, each its own folder. */
export function servesTenants(config: Pick<Config, "TENANT">): boolean {
	return typeof config.TENANT === "string";
}

/** A file of the library's exports; `refusal` when it names anything else. */
function exportsFile(
	config: Config,
	requested: string,
	refusal: string,
): string {
	const root = resolve(config.EXPORTS_DIR);
	const candidate = resolve(root, requested);
	if (isAbsolute(requested) || !candidate.startsWith(root + sep))
		throw new Error(refusal);
	return candidate;
}

/** Where an export or a snapshot is written. */
export function outputFile(
	config: Config,
	requested: string,
	refusal: string,
): string {
	return servesTenants(config)
		? exportsFile(config, requested, refusal)
		: resolveSafeOutputPath(requested, config.EXPORTS_DIR);
}

/** The bundle an import reads. */
export function importFile(config: Config, requested: string): string {
	if (servesTenants(config))
		return exportsFile(config, requested, REFUSE_IMPORT_INPUT);
	return isAbsolute(requested)
		? requested
		: resolve(config.EXPORTS_DIR, requested);
}

/** How an answer names a file the server wrote or read. */
export function shownFile(config: Config, file: string): string {
	return servesTenants(config)
		? `exports/${relative(resolve(config.EXPORTS_DIR), file)}`
		: file;
}
