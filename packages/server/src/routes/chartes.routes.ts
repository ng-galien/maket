/**
 * chartes routes — read-only JSON endpoints exposing stored brand charters.
 */

import type {
	CharteGetResponse,
	ChartesListResponse,
	HttpErrorResponse,
} from "@maket/shared";
import type { Store } from "@maket/store";
import type { Response } from "express";
import { Router as createRouter, type Router } from "express";

export interface ChartesRouterDeps {
	store: Store;
}

export function createChartesRouter({ store }: ChartesRouterDeps): Router {
	const router = createRouter();

	router.get(
		"/api/chartes",
		async (_req, res: Response<ChartesListResponse | HttpErrorResponse>) => {
			try {
				res.json(await store.loadAllChartes());
			} catch (e: any) {
				res.status(500).json({ error: e.message });
			}
		},
	);

	router.get(
		"/api/charte/:name",
		async (req, res: Response<CharteGetResponse>) => {
			try {
				const charte = await store.loadCharte(req.params.name);
				if (!charte) return res.status(404).json({ error: "Charte not found" });
				res.json(charte);
			} catch (e: any) {
				res.status(500).json({ error: e.message });
			}
		},
	);

	return router;
}
