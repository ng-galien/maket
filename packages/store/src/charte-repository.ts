import type { Charte } from "./charte.js";

export interface CharteRepository {
	saveCharte(c: Charte): void;
	loadAllChartes(): Charte[];
	loadCharte(name: string): Charte | null;
	deleteCharte(name: string): boolean;
}
