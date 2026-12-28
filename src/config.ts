import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { normalizeProxy } from "./proxy.ts";
import {
	DEFAULT_CONTEXT_WINDOW,
	DEFAULT_MAX_TOKENS,
	normalizeApiFormat,
	type MoreApiConfig,
	type MoreApiProvider,
} from "./types.ts";

export const CONFIG_FILENAME = "more-api.json";

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

export interface LoadConfigResult {
	config: MoreApiConfig;
	path: string;
	warning?: string;
}

export function emptyConfig(): MoreApiConfig {
	return { version: 1, providers: [] };
}

export function getConfigPath(agentDir: string = getAgentDir()): string {
	return join(agentDir, CONFIG_FILENAME);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function positiveInteger(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
	return Math.floor(value);
}

function normalizeLoadedProvider(value: unknown): MoreApiProvider | undefined {
	if (!isRecord(value)) return undefined;

	const id = nonEmptyString(value.id);
	const name = nonEmptyString(value.name);
	const baseUrl = nonEmptyString(value.baseUrl);
	const apiKey = typeof value.apiKey === "string" ? value.apiKey : undefined;
	if (!id || !name || !baseUrl || apiKey === undefined) return undefined;

	const models = Array.isArray(value.models)
		? value.models.filter((model): model is string => typeof model === "string").map((model) => model.trim())
		: [];

	const proxy = nonEmptyString(value.proxy);
	return {
		id,
		name,
		api: normalizeApiFormat(value.api),
		baseUrl,
		apiKey,
		...(proxy ? { proxy } : {}),
		models: [...new Set(models.filter(Boolean))],
		contextWindow: positiveInteger(value.contextWindow, DEFAULT_CONTEXT_WINDOW),
		maxTokens: positiveInteger(value.maxTokens, DEFAULT_MAX_TOKENS),
		reasoning: value.reasoning === true,
		createdAt: nonEmptyString(value.createdAt) ?? new Date(0).toISOString(),
		...(nonEmptyString(value.updatedAt) ? { updatedAt: nonEmptyString(value.updatedAt) } : {}),
	};
}

export function loadConfig(agentDir?: string): LoadConfigResult {
	const path = getConfigPath(agentDir);
	if (!existsSync(path)) {
		return { config: emptyConfig(), path };
	}

	try {
		const raw = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed)) {
			return { config: emptyConfig(), path, warning: `${path} is not a JSON object; ignoring it.` };
		}

		const rawProviders = Array.isArray(parsed.providers) ? parsed.providers : [];
		const providers = rawProviders
			.map(normalizeLoadedProvider)
			.filter((provider): provider is MoreApiProvider => provider !== undefined);
		const skipped = rawProviders.length - providers.length;

		return {
			config: { version: 1, providers },
			path,
			...(skipped > 0
				? { warning: `${path}: skipped ${skipped} invalid provider entr${skipped === 1 ? "y" : "ies"}.` }
				: {}),
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			config: emptyConfig(),
			path,
			warning: `Could not read ${path}: ${message}. Starting with no more-api providers.`,
		};
	}
}

export function saveConfig(config: MoreApiConfig, agentDir?: string): string {
	const path = getConfigPath(agentDir);
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

	const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
	writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	renameSync(tempPath, path);

	try {
		chmodSync(path, 0o600);
	} catch {
		// Windows and some file systems do not support POSIX modes. The file is still user-owned.
	}

	return path;
}

export function upsertProvider(config: MoreApiConfig, provider: MoreApiProvider): MoreApiConfig {
	const providers = config.providers.filter((entry) => entry.id !== provider.id);
	providers.push(provider);
	providers.sort((a, b) => a.name.localeCompare(b.name));
	return { version: 1, providers };
}

export function removeProvider(config: MoreApiConfig, providerId: string): MoreApiConfig {
	return { version: 1, providers: config.providers.filter((entry) => entry.id !== providerId) };
}

export function slugify(input: string): string {
	const slug = input
		.normalize("NFKD")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 64);
	if (!slug) return "api";
	return /^[a-z]/.test(slug) ? slug : `api-${slug}`;
}

export function uniqueProviderId(base: string, taken: Iterable<string>): string {
	const used = new Set(taken);
	if (!used.has(base)) return base;
	let index = 2;
	while (used.has(`${base}-${index}`)) index += 1;
	return `${base}-${index}`;
}

/**
 * Escapes a literal value for Pi's models.json/provider config syntax:
 * `$` starts environment interpolation and a leading `!` runs a command.
 */
export function escapeConfigValue(value: string): string {
	let escaped = value.replace(/\$/g, () => "$$");
	if (escaped.startsWith("!")) escaped = `$!${escaped.slice(1)}`;
	return escaped;
}

export function maskApiKey(key: string): string {
	if (key.length <= 8) return "•".repeat(Math.max(4, Math.min(key.length, 12)));
	return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export function validateProvider(provider: MoreApiProvider): void {
	if (!PROVIDER_ID_RE.test(provider.id)) {
		throw new Error(
			`Invalid provider id "${provider.id}". Use lowercase letters, digits, ".", "_" or "-".`,
		);
	}
	if (!provider.name.trim()) throw new Error("Provider name must not be empty.");
	if (!provider.apiKey) throw new Error("API key must not be empty.");
	if (provider.models.length === 0) throw new Error("Select at least one model.");

	let url: URL;
	try {
		url = new URL(provider.baseUrl);
	} catch {
		throw new Error(`Invalid base URL: ${provider.baseUrl}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("Base URL must use http:// or https://.");
	}
	if (provider.proxy) normalizeProxy(provider.proxy);
	if (!Number.isInteger(provider.contextWindow) || provider.contextWindow < 1024) {
		throw new Error("Context window must be an integer of at least 1024 tokens.");
	}
	if (!Number.isInteger(provider.maxTokens) || provider.maxTokens < 1) {
		throw new Error("Max output tokens must be a positive integer.");
	}
	if (provider.maxTokens > provider.contextWindow) {
		throw new Error("Max output tokens cannot exceed the context window.");
	}
}
