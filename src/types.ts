export const DEFAULT_CONTEXT_WINDOW = 256_000;
export const DEFAULT_MAX_TOKENS = 16_384;

export interface MoreApiProvider {
	/** Stable provider id used by Pi and by the model registry. */
	id: string;
	/** Display name shown in Pi's model/login UI. */
	name: string;
	/** OpenAI-compatible base URL, usually ending in /v1. */
	baseUrl: string;
	/** Raw API key. Stored only in more-api.json with 0600 permissions. */
	apiKey: string;
	/** Optional HTTP(S) proxy URL, for example http://127.0.0.1:7890. */
	proxy?: string;
	/** Selected model ids. */
	models: string[];
	/** Context window applied to every selected model. */
	contextWindow: number;
	/** Maximum output tokens applied to every selected model. */
	maxTokens: number;
	/** Whether the models support Pi reasoning/thinking. */
	reasoning: boolean;
	createdAt: string;
	updatedAt?: string;
}

export interface MoreApiConfig {
	version: 1;
	providers: MoreApiProvider[];
}

export interface DiscoveredModel {
	id: string;
}
