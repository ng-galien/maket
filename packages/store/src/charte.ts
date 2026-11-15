export interface CharteTokens {
	color?: Record<string, string>;
	font?: Record<string, string>;
	spacing?: Record<string, string>;
	radius?: Record<string, string>;
	shadow?: Record<string, string>;
	[key: string]: Record<string, string> | undefined;
}

export interface CharteVoice {
	personality?: string[];
	do?: string[];
	dont?: string[];
	formality?: string;
	vocabulary?: string[];
	examples?: { good: string; bad: string; context?: string }[];
}

export interface CharteRules {
	titles?: string;
	photos?: string;
	layout?: string;
	[key: string]: string | undefined;
}

export interface Charte {
	name: string;
	description?: string;
	tokens: CharteTokens;
	voice?: CharteVoice;
	rules?: CharteRules;
	css?: string;
}
