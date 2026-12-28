import { DEFAULT_API_FORMAT, normalizeApiFormat, type MoreApiFormat } from "./types.ts";

export type DiscoveryErrorKind = "invalid" | "auth" | "not-found" | "network" | "parse" | "empty";

export class DiscoveryError extends Error {
	readonly kind: DiscoveryErrorKind;
	readonly status?: number;

	constructor(kind: DiscoveryErrorKind, message: string, options?: { status?: number; cause?: unknown }) {
		super(message, options);
		this.name = "DiscoveryError";
		this.kind = kind;
		if (options?.status !== undefined) this.status = options.status;
	}
}

export interface DiscoverModelsOptions {
	entryPoint: string;
	apiKey: string;
	/** Wire format used by the provider. Defaults to OpenAI-compatible discovery. */
	api?: MoreApiFormat;
	/** Custom fetch, for example one that routes through the configured proxy. */
	fetchImpl?: typeof globalThis.fetch;
	/** Caller cancellation. */
	signal?: AbortSignal;
	timeoutMs?: number;
}

export interface DiscoverModelsResult {
	/** Base URL that should be used for chat completions. */
	baseUrl: string;
	/** The /models URL that succeeded. */
	modelsUrl: string;
	modelIds: string[];
	/** True when the /v1/models fallback was used. */
	usedFallback: boolean;
}

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const VERSION_SUFFIX_RE = /\/v\d+$/i;
const DEFAULT_TIMEOUT_MS = 15_000;

function isLocalHost(host: string): boolean {
	const value = host.toLowerCase();
	return (
		value.startsWith("localhost") ||
		value.startsWith("127.") ||
		value.startsWith("0.0.0.0") ||
		value.startsWith("[::1]") ||
		value.startsWith("::1")
	);
}

/**
 * Normalizes a user-supplied entry point into an http(s) base URL:
 * adds a scheme when missing and drops trailing slashes and chat/messages suffixes.
 */
export function normalizeEntryPoint(raw: string): string {
	const value = raw.trim();
	if (!value) throw new DiscoveryError("invalid", "Entry point is required.");

	let withScheme = value;
	if (!SCHEME_RE.test(withScheme)) {
		const host = withScheme.split("/", 1)[0] ?? withScheme;
		withScheme = `${isLocalHost(host) ? "http" : "https"}://${withScheme}`;
	}

	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		throw new DiscoveryError("invalid", `Invalid entry point: ${value}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new DiscoveryError("invalid", "Entry point must use http:// or https://.");
	}
	if (!url.hostname) throw new DiscoveryError("invalid", `Invalid entry point: ${value}`);

	let path = url.pathname.replace(/\/+$/, "");
	path = path.replace(/\/chat\/completions$/i, "").replace(/\/messages$/i, "");
	url.pathname = path || "/";
	url.search = "";
	url.hash = "";

	const normalized = url.toString();
	return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

/**
 * Returns the base URL expected by the selected wire format.
 * The Anthropic SDK appends `/v1/messages` to the configured base URL, so a
 * trailing `/v1` has to be removed before saving or registering the provider.
 */
export function normalizeBaseUrlForApi(baseUrl: string, api: MoreApiFormat): string {
	const value = baseUrl.trim().replace(/\/+$/, "");
	if (api !== "anthropic-messages") return value;
	return value.replace(/\/messages$/i, "").replace(/\/v1$/i, "");
}

export function buildModelsUrls(baseUrl: string): string[] {
	// Most OpenAI-compatible servers expose chat under /v1 even when they also
	// serve the catalog at the root. Prefer /v1 so a successful probe does not
	// save a base URL whose /chat/completions path is a web page.
	if (VERSION_SUFFIX_RE.test(baseUrl)) return [`${baseUrl}/models`];
	return [`${baseUrl}/v1/models`, `${baseUrl}/models`];
}

function modelIdFromItem(item: unknown): string | undefined {
	if (typeof item === "string") return item.trim() || undefined;
	if (typeof item !== "object" || item === null) return undefined;

	const record = item as Record<string, unknown>;
	for (const key of ["id", "name", "model"]) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

/** Parses the common OpenAI-compatible model list shapes. */
export function parseModelIds(payload: unknown): string[] {
	const found: string[] = [];

	const collect = (item: unknown) => {
		const id = modelIdFromItem(item);
		if (id) found.push(id);
	};

	if (Array.isArray(payload)) {
		for (const item of payload) collect(item);
	} else if (typeof payload === "object" && payload !== null) {
		const record = payload as Record<string, unknown>;
		for (const key of ["data", "models", "result"]) {
			const value = record[key];
			if (Array.isArray(value)) {
				for (const item of value) collect(item);
			}
		}
	}

	return [...new Set(found)].sort((a, b) => a.localeCompare(b));
}

function errorMessageFromBody(body: string): string {
	const compact = body.replace(/\s+/g, " ").trim();
	return compact.length > 200 ? `${compact.slice(0, 200)}…` : compact;
}

function buildDiscoveryHeaders(api: MoreApiFormat, apiKey: string): Record<string, string> {
	if (api === "anthropic-messages") {
		return {
			Accept: "application/json",
			"anthropic-version": "2023-06-01",
			"x-api-key": apiKey,
			// Some Anthropic-compatible gateways only accept bearer auth.
			Authorization: `Bearer ${apiKey}`,
		};
	}
	return {
		Accept: "application/json",
		Authorization: `Bearer ${apiKey}`,
	};
}

async function fetchModelsUrl(
	url: string,
	api: MoreApiFormat,
	apiKey: string,
	fetchImpl: typeof globalThis.fetch,
	signal: AbortSignal | undefined,
	timeoutMs: number,
): Promise<{ status: number; ok: boolean; body: string; timedOut: boolean }> {
	const timeoutController = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		timeoutController.abort(new Error(`Request timed out after ${timeoutMs} ms`));
	}, timeoutMs);
	timer.unref?.();

	const combinedSignal = signal
		? AbortSignal.any([signal, timeoutController.signal])
		: timeoutController.signal;

	try {
		const response = await fetchImpl(url, {
			method: "GET",
			headers: buildDiscoveryHeaders(api, apiKey),
			signal: combinedSignal,
		});
		const body = await response.text();
		return { status: response.status, ok: response.ok, body, timedOut };
	} catch (error) {
		if (signal?.aborted) throw error;
		if (timedOut) {
			throw new DiscoveryError("network", `Timed out after ${timeoutMs} ms while requesting ${url}.`, {
				cause: error,
			});
		}
		const message = error instanceof Error ? error.message : String(error);
		throw new DiscoveryError("network", `Request to ${url} failed: ${message}`, { cause: error });
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Queries an OpenAI- or Anthropic-compatible /models endpoint and returns the model ids.
 * Tries `{base}/v1/models` first and `{base}/models` when the base has no version suffix.
 */
export async function discoverModels(options: DiscoverModelsOptions): Promise<DiscoverModelsResult> {
	const api = options.api ? normalizeApiFormat(options.api) : DEFAULT_API_FORMAT;
	const baseUrl = normalizeEntryPoint(options.entryPoint);
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const urls = buildModelsUrls(baseUrl);

	let lastError: DiscoveryError | undefined;
	let authError: DiscoveryError | undefined;

	for (const modelsUrl of urls) {
		options.signal?.throwIfAborted();

		let response: Awaited<ReturnType<typeof fetchModelsUrl>>;
		try {
			response = await fetchModelsUrl(modelsUrl, api, options.apiKey, fetchImpl, options.signal, timeoutMs);
		} catch (error) {
			if (options.signal?.aborted) throw error;
			lastError = error instanceof DiscoveryError ? error : new DiscoveryError("network", String(error));
			continue;
		}

		if (response.status === 401 || response.status === 403) {
			authError = new DiscoveryError(
				"auth",
				`The endpoint rejected the API key (HTTP ${response.status}). Check the key for ${baseUrl}.`,
				{ status: response.status },
			);
			lastError = authError;
			continue;
		}

		if (!response.ok) {
			const detail = errorMessageFromBody(response.body);
			lastError = new DiscoveryError(
				response.status === 404 ? "not-found" : "network",
				`${modelsUrl} returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
				{ status: response.status },
			);
			continue;
		}

		let payload: unknown;
		try {
			payload = JSON.parse(response.body);
		} catch {
			throw new DiscoveryError("parse", `${modelsUrl} did not return valid JSON.`);
		}

		const modelIds = parseModelIds(payload);
		if (modelIds.length === 0) {
			lastError = new DiscoveryError("empty", `${modelsUrl} returned no model ids.`);
			continue;
		}

		const resolvedBaseUrl = normalizeBaseUrlForApi(modelsUrl.slice(0, -"/models".length), api);
		return {
			baseUrl: resolvedBaseUrl,
			modelsUrl,
			modelIds,
			usedFallback: modelsUrl !== urls[0],
		};
	}

	throw (
		authError ??
		lastError ??
		new DiscoveryError("network", `Could not find a /models endpoint for ${baseUrl}.`)
	);
}
