import type {
	ExtensionAPI,
	ProviderConfig,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";
import { anthropicMessagesApi, openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import { escapeConfigValue } from "./config.ts";
import { createProxyFetch, normalizeProxy } from "./proxy.ts";
import { DEFAULT_API_FORMAT, type MoreApiProvider } from "./types.ts";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const openAICompletions = openAICompletionsApi();
const anthropicMessages = anthropicMessagesApi();

interface ActiveRegistration {
	close?: () => Promise<void>;
}

const activeRegistrations = new Map<string, ActiveRegistration>();

export function buildProviderConfig(
	provider: MoreApiProvider,
	proxyFetch?: typeof globalThis.fetch,
): ProviderConfig {
	const models: ProviderModelConfig[] = provider.models.map((modelId) => ({
		id: modelId,
		name: modelId,
		reasoning: provider.reasoning,
		input: ["text"],
		cost: { ...ZERO_COST },
		contextWindow: provider.contextWindow,
		maxTokens: provider.maxTokens,
	}));

	const api = provider.api ?? DEFAULT_API_FORMAT;
	const config: ProviderConfig = {
		name: provider.name,
		baseUrl: provider.baseUrl,
		apiKey: escapeConfigValue(provider.apiKey),
		api,
		models,
	};

	if (proxyFetch) {
		config.streamSimple =
			api === "anthropic-messages"
				? (model, context, options) =>
						anthropicMessages.streamSimple(model as Model<"anthropic-messages">, context, {
							...options,
							fetch: proxyFetch,
						})
				: (model, context, options) =>
						openAICompletions.streamSimple(model as Model<"openai-completions">, context, {
							...options,
							fetch: proxyFetch,
						});
	}

	return config;
}

/**
 * Registers (or re-registers) a provider from more-api.json.
 * Re-registration always unregisters first so removed fields, such as a proxy, do not linger.
 */
export function registerMoreApiProvider(pi: ExtensionAPI, provider: MoreApiProvider): void {
	unregisterMoreApiProvider(pi, provider.id);

	const proxy = normalizeProxy(provider.proxy);
	const proxyHandle = proxy ? createProxyFetch(proxy) : undefined;

	try {
		pi.registerProvider(provider.id, buildProviderConfig(provider, proxyHandle?.fetch));
	} catch (error) {
		void proxyHandle?.close();
		throw error;
	}

	activeRegistrations.set(provider.id, {
		close: proxyHandle ? () => proxyHandle.close() : undefined,
	});
}

export function unregisterMoreApiProvider(pi: ExtensionAPI, providerId: string): void {
	pi.unregisterProvider(providerId);
	const registration = activeRegistrations.get(providerId);
	if (!registration) return;
	activeRegistrations.delete(providerId);
	void registration.close?.();
}

export async function closeAllMoreApiProviders(): Promise<void> {
	const registrations = [...activeRegistrations.values()];
	activeRegistrations.clear();
	await Promise.allSettled(registrations.map((registration) => registration.close?.()));
}
