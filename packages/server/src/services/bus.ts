/**
 * bus — typed event emitter for decoupling mutations from side effects.
 *
 * Consumed via DI: plugins receive `bus` as a destructured dependency.
 * The legacy `../bus.ts` module re-exports a default instance for backward
 * compatibility during the Awilix migration (Phase 2). Handlers are migrated
 * to container-injected `bus` in Phase 3.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import type {
	AssetCategoryUpdate,
	Settings,
	ToastKey,
	ToastLevel,
} from "@maket/shared";

export interface BusEvents {
	"document:created": { docName: string };
	"document:saved": { docName: string };
	"document:loaded": { docName: string };
	"document:renamed": { oldName: string; docName: string };
	"document:focused": { docName: string };
	"workspace:fit-view": Record<string, never>;
	"document:deleted": { docName: string };
	"canvas:changed": { docName: string };
	"element:updated": { docName: string; id: string };
	"assets:changed": { categoryUpdates?: AssetCategoryUpdate[] };
	"meta:updated": { docName: string };
	/** A document was pinned (`pinnedAt` set) or unpinned (`pinnedAt` null). */
	"document:pinned": { docName: string; pinnedAt: string | null };
	/** A measured list flow changed the rendered page list of a document. */
	"document:flowed": { docName: string };
	"charte:updated": { name: string; css: string };
	"charte:removed": { name: string };
	"collection:saved": { name: string };
	"collection:deleted": { name: string };
	"structured-workspace:changed": { workspaceId: string };
	/** A workspace and its documents were deleted; its item source is closed. */
	"structured-workspace:deleted": { workspaceId: string };
	/** An item source re-read its index or one item. */
	"structured-workspace:source-changed": {
		workspaceId: string;
		scope: "index" | "item";
		itemId?: string;
	};
	/** The window of a collection was read again, replaced or extended. */
	"structured-workspace:window-changed": {
		workspaceId: string;
		collectionId: string;
	};
	"document-state:changed": {
		docName: string;
		revision: number;
		paths: string[];
		schemaChanged?: boolean;
		attached?: boolean;
	};
	/** Revision retention was set; `pruned` revisions were deleted for good. */
	"document-state:retention-changed": {
		docName: string;
		retention: number | null;
		pruned: number;
	};
	/** A page↔collection preview cursor moved; listeners re-broadcast the
	 * full snapshot (`collectionCursors.snapshot()`). */
	"collection-cursor:changed": Record<string, never>;
	"messages:acked": { ids: string[] };
	/** `documentId`: the document a new annotation was placed on. */
	"annotations:changed": { documentId?: string };
	"settings:changed": Settings;
	toast: {
		key: ToastKey;
		params?: Record<string, string | number>;
		level?: ToastLevel;
		duration?: number;
	};
}

export type BusListener<K extends keyof BusEvents> = (
	payload: BusEvents[K],
) => unknown;

export interface Bus {
	/** Run `operation` and hold the events it emits; they are published in
	 * order once it resolves, and dropped when it rejects. */
	batch<T>(operation: () => Promise<T>): Promise<T>;
	/** Call the listeners registered when the event is emitted, one after the
	 * other in registration order; stops at the first that fails and rejects
	 * with its error. Inside a batch, the event waits for the batch's end. */
	emit<K extends keyof BusEvents>(
		event: K,
		payload: BusEvents[K],
	): Promise<void>;
	on<K extends keyof BusEvents>(event: K, fn: BusListener<K>): void;
	off<K extends keyof BusEvents>(event: K, fn: BusListener<K>): void;
}

interface BatchQueue {
	open: boolean;
	publish: Array<() => Promise<void>>;
}

class BusImpl implements Bus {
	private ee = new EventEmitter();
	private batches = new AsyncLocalStorage<BatchQueue>();

	async batch<T>(operation: () => Promise<T>): Promise<T> {
		const current = this.batches.getStore();
		if (current?.open) {
			const checkpoint = current.publish.length;
			try {
				return await operation();
			} catch (error) {
				current.publish.splice(checkpoint);
				throw error;
			}
		}
		const queue: BatchQueue = { open: true, publish: [] };
		let result: T;
		try {
			result = await this.batches.run(queue, operation);
		} finally {
			queue.open = false;
		}
		await this.batches.exit(async () => {
			for (const publish of queue.publish) await publish();
		});
		return result;
	}

	async emit<K extends keyof BusEvents>(
		event: K,
		payload: BusEvents[K],
	): Promise<void> {
		const queue = this.batches.getStore();
		if (queue?.open) {
			queue.publish.push(() => this.deliver(event, payload));
			return;
		}
		await this.deliver(event, payload);
	}

	private async deliver<K extends keyof BusEvents>(
		event: K,
		payload: BusEvents[K],
	): Promise<void> {
		const listeners = this.ee.listeners(event) as BusListener<K>[];
		for (const listener of listeners) await listener(payload);
	}

	on<K extends keyof BusEvents>(event: K, fn: BusListener<K>): void {
		this.ee.on(event, fn as (...args: unknown[]) => void);
	}

	off<K extends keyof BusEvents>(event: K, fn: BusListener<K>): void {
		this.ee.off(event, fn as (...args: unknown[]) => void);
	}
}

/** Factory — produces a fresh bus instance. Register with `asFunction(createBus).singleton()`. */
export function createBus(): Bus {
	return new BusImpl();
}
