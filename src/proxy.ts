import { ProxyAgent, fetch as undiciFetch } from "undici";

export interface ProxyFetchHandle {
	fetch: typeof globalThis.fetch;
	close(): Promise<void>;
}

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

/**
 * Normalizes a user-supplied proxy address.
 * `127.0.0.1:7890` becomes `http://127.0.0.1:7890`.
 * Returns undefined for an empty value.
 */
export function normalizeProxy(raw: string | undefined): string | undefined {
	const value = raw?.trim();
	if (!value) return undefined;

	const withScheme = SCHEME_RE.test(value) ? value : `http://${value}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		throw new Error("Invalid proxy URL. Expected something like http://127.0.0.1:7890.");
	}

	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(
			`Unsupported proxy protocol "${url.protocol}". Use an http:// or https:// proxy such as http://127.0.0.1:7890.`,
		);
	}
	if (!url.hostname) {
		throw new Error("Invalid proxy URL: missing host.");
	}

	const normalized = url.toString();
	return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

/**
 * Hides proxy credentials before displaying a proxy URL in the UI.
 */
export function maskProxyUrl(proxy: string | undefined): string | undefined {
	if (!proxy) return proxy;
	try {
		const url = new URL(proxy);
		if (!url.username && !url.password) return proxy;
		const auth = url.username && url.password ? "***:***" : "***";
		const path = url.pathname === "/" ? "" : url.pathname;
		return `${url.protocol}//${auth}@${url.host}${path}${url.search}`;
	} catch {
		return "***";
	}
}

/**
 * Creates a fetch implementation that routes every request through the given HTTP(S) proxy.
 * The caller owns the handle and must close it when the provider is unregistered or Pi exits.
 */
export function createProxyFetch(proxy: string): ProxyFetchHandle {
	const dispatcher = new ProxyAgent(proxy);
	const proxyFetch = ((input: unknown, init?: unknown) =>
		undiciFetch(input as Parameters<typeof undiciFetch>[0], {
			...(init as Parameters<typeof undiciFetch>[1]),
			dispatcher,
		})) as typeof globalThis.fetch;

	return {
		fetch: proxyFetch,
		async close() {
			await dispatcher.close();
		},
	};
}
