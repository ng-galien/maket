import type { Session } from "./session.js";

/** A repository of the Store contract as the PostgreSQL adapter writes it:
 * the same methods, each receiving the session of its call first. */
export type Implementation<T> = {
	[K in keyof T]: T[K] extends (...args: infer A) => infer R
		? (session: Session, ...args: A) => R
		: never;
};
