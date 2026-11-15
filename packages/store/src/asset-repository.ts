export interface AssetInput {
	filename: string;
	title?: string;
	description?: string;
	category?: string;
	tags?: string[];
	credit?: string;
	width?: number;
	height?: number;
	orientation?: string;
}

export interface AssetRow {
	filename: string;
	title: string | null;
	description: string | null;
	category: string | null;
	tags: string[];
	credit: string | null;
	width: number | null;
	height: number | null;
	orientation: string | null;
	created_at: string;
}

export interface AssetRepository {
	saveAsset(a: AssetInput): Promise<void>;
	saveAssets(assets: AssetInput[]): Promise<void>;
	loadAllAssets(): Promise<AssetRow[]>;
	loadAsset(filename: string): Promise<AssetRow | null>;
	deleteAsset(filename: string): Promise<boolean>;
}
