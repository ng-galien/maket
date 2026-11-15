import type { Charte } from "./charte.js";

export interface CharteRepository {
	saveCharte(c: Charte): Promise<void>;
	loadAllChartes(): Promise<Charte[]>;
	loadCharte(name: string): Promise<Charte | null>;
	deleteCharte(name: string): Promise<boolean>;
}
