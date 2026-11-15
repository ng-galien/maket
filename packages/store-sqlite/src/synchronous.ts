/** The SQLite form of a repository of the Store contract: the same methods,
 * answering their value directly. The Store wraps each one into a promise. */
export type Synchronous<T> = {
	[K in keyof T]: T[K] extends (...args: infer A) => Promise<infer R>
		? (...args: A) => R
		: T[K];
};
