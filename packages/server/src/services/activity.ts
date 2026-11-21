/**
 * activity — what holds a library in memory: requests in progress, open
 * windows, and work started outside a request. A library is released only
 * when nothing holds it.
 */

export interface Activity {
	/** Hold the library until the returned function is called. */
	hold(): () => void;
	/** Hold the library until `work` settles, and return it. */
	track<T>(work: Promise<T>): Promise<T>;
	/** Whether anything holds the library. */
	busy(): boolean;
	/** Call `listener` each time the last hold ends. */
	onIdle(listener: () => void): void;
}

export function createActivity(): Activity {
	let holds = 0;
	const listeners: Array<() => void> = [];
	const hold = () => {
		holds += 1;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			holds -= 1;
			if (holds === 0) for (const listener of listeners) listener();
		};
	};
	return {
		hold,
		track(work) {
			const release = hold();
			work.then(release, release);
			return work;
		},
		busy: () => holds > 0,
		onIdle(listener) {
			listeners.push(listener);
		},
	};
}
