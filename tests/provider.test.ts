import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	buildProviderConfig,
	closeAllMoreApiProviders,
	registerMoreApiProvider,
} from "../src/provider.ts";
import type { MoreApiProvider } from "../src/types.ts";

const provider: MoreApiProvider = {
	id: "my-api",
	name: "My API",
	api: "openai-completions",
	baseUrl: "https://api.example.com/v1",
	apiKey: "sk-$test",
	models: ["model-a", "model-b"],
	contextWindow: 256_000,
	maxTokens: 16_384,
	reasoning: true,
	createdAt: "2026-01-01T00:00:00.000Z",
};

test("buildProviderConfig maps provider metadata", () => {
	const config = buildProviderConfig(provider);
	assert.equal(config.name, "My API");
	assert.equal(config.baseUrl, "https://api.example.com/v1");
	assert.equal(config.api, "openai-completions");
	assert.equal(config.apiKey, "sk-$$test");
	assert.equal(config.streamSimple, undefined);
	assert.deepEqual(
		config.models?.map((model) => model.id),
		["model-a", "model-b"],
	);
	const firstModel = config.models?.[0] as
		| { reasoning?: boolean; contextWindow?: number; maxTokens?: number }
		| undefined;
	assert.equal(firstModel?.reasoning, true);
	assert.equal(firstModel?.contextWindow, 256_000);
	assert.equal(firstModel?.maxTokens, 16_384);
});

test("buildProviderConfig registers Anthropic Messages providers", () => {
	const config = buildProviderConfig({
		...provider,
		api: "anthropic-messages",
		baseUrl: "https://api.example.com",
	});
	assert.equal(config.api, "anthropic-messages");
	assert.equal(config.baseUrl, "https://api.example.com");
	assert.equal(config.apiKey, "sk-$$test");
});

test("buildProviderConfig adds a proxy-aware streamSimple", () => {
	const proxyFetch = (async () => new Response("{}")) as typeof globalThis.fetch;
	const config = buildProviderConfig(provider, proxyFetch);
	assert.equal(typeof config.streamSimple, "function");

	const anthropicConfig = buildProviderConfig({ ...provider, api: "anthropic-messages" }, proxyFetch);
	assert.equal(anthropicConfig.api, "anthropic-messages");
	assert.equal(typeof anthropicConfig.streamSimple, "function");
});

test("registerMoreApiProvider unregisters before registering", async () => {
	const calls: string[] = [];
	const pi = {
		registerProvider(providerId: string) {
			calls.push(`register:${providerId}`);
		},
		unregisterProvider(providerId: string) {
			calls.push(`unregister:${providerId}`);
		},
	} as unknown as ExtensionAPI;

	try {
		registerMoreApiProvider(pi, provider);
		assert.deepEqual(calls, ["unregister:my-api", "register:my-api"]);
	} finally {
		await closeAllMoreApiProviders();
	}
});
