import assert from "node:assert/strict";
import test from "node:test";
import {
	DiscoveryError,
	buildModelsUrls,
	discoverModels,
	normalizeBaseUrlForApi,
	normalizeEntryPoint,
	parseModelIds,
} from "../src/endpoint.ts";
import { startFakeOpenAI } from "./fixtures/fake-openai.ts";

test("normalizeEntryPoint adds schemes and strips API suffixes", () => {
	assert.equal(normalizeEntryPoint("api.example.com"), "https://api.example.com");
	assert.equal(normalizeEntryPoint("127.0.0.1:11434"), "http://127.0.0.1:11434");
	assert.equal(normalizeEntryPoint("localhost:9931/"), "http://localhost:9931");
	assert.equal(normalizeEntryPoint("https://api.example.com/v1/"), "https://api.example.com/v1");
	assert.equal(
		normalizeEntryPoint("https://api.example.com/v1/chat/completions"),
		"https://api.example.com/v1",
	);
	assert.equal(
		normalizeEntryPoint("https://api.example.com/v1/messages"),
		"https://api.example.com/v1",
	);
	assert.throws(() => normalizeEntryPoint("ftp://example.com"), /must use http/);
	assert.throws(() => normalizeEntryPoint("   "), /required/);
});

test("buildModelsUrls adds the /v1 fallback for unversioned bases", () => {
	assert.deepEqual(buildModelsUrls("http://localhost:11434"), [
		"http://localhost:11434/v1/models",
		"http://localhost:11434/models",
	]);
	assert.deepEqual(buildModelsUrls("http://localhost:11434/v1"), [
		"http://localhost:11434/v1/models",
	]);
});

test("parseModelIds supports common catalog shapes", () => {
	assert.deepEqual(parseModelIds({ data: [{ id: "b" }, { id: "a" }, { id: "a" }] }), ["a", "b"]);
	assert.deepEqual(parseModelIds({ models: [{ name: "x" }, "y"] }), ["x", "y"]);
	assert.deepEqual(parseModelIds(["m1", { model: "m2" }]), ["m1", "m2"]);
	assert.deepEqual(parseModelIds({ nope: true }), []);
});

test("discoverModels prefers /v1/models for unversioned bases", async () => {
	const server = await startFakeOpenAI({ models: ["model-a", "model-b"], modelsPath: "/v1/models" });
	try {
		const result = await discoverModels({ entryPoint: server.url, apiKey: "test" });
		assert.equal(result.baseUrl, `${server.url}/v1`);
		assert.equal(result.modelsUrl, `${server.url}/v1/models`);
		assert.equal(result.usedFallback, false);
		assert.deepEqual(result.modelIds, ["model-a", "model-b"]);
		assert.equal(server.requests[0]?.authorization, "Bearer test");
	} finally {
		await server.close();
	}
});

test("discoverModels falls back to a root /models endpoint", async () => {
	const server = await startFakeOpenAI({ models: ["root-model"], modelsPath: "/models" });
	try {
		const result = await discoverModels({ entryPoint: server.url, apiKey: "test" });
		assert.equal(result.baseUrl, server.url);
		assert.equal(result.modelsUrl, `${server.url}/models`);
		assert.equal(result.usedFallback, true);
		assert.deepEqual(result.modelIds, ["root-model"]);
	} finally {
		await server.close();
	}
});

test("normalizeBaseUrlForApi strips the Anthropic version suffix", () => {
	assert.equal(
		normalizeBaseUrlForApi("https://api.example.com/v1", "anthropic-messages"),
		"https://api.example.com",
	);
	assert.equal(
		normalizeBaseUrlForApi("https://api.example.com/anthropic/v1", "anthropic-messages"),
		"https://api.example.com/anthropic",
	);
	assert.equal(
		normalizeBaseUrlForApi("https://api.example.com/v1", "openai-completions"),
		"https://api.example.com/v1",
	);
});

test("discoverModels uses Anthropic headers and returns an SDK-compatible base URL", async () => {
	const server = await startFakeOpenAI({ models: ["claude-test"], modelsPath: "/v1/models" });
	try {
		const result = await discoverModels({
			entryPoint: `${server.url}/v1/messages`,
			api: "anthropic-messages",
			apiKey: "sk-ant-test",
		});
		assert.equal(result.baseUrl, server.url);
		assert.equal(result.modelsUrl, `${server.url}/v1/models`);
		assert.deepEqual(result.modelIds, ["claude-test"]);
		assert.equal(server.requests[0]?.xApiKey, "sk-ant-test");
		assert.equal(server.requests[0]?.anthropicVersion, "2023-06-01");
	} finally {
		await server.close();
	}
});

test("discoverModels reports rejected API keys", async () => {
	const server = await startFakeOpenAI({ requireKey: "correct" });
	try {
		await assert.rejects(
			() =>
				discoverModels({
					entryPoint: `${server.url}/v1`,
					apiKey: "wrong",
				}),
			(error: unknown) => {
				assert.ok(error instanceof DiscoveryError);
				assert.equal(error.kind, "auth");
				assert.equal(error.status, 401);
				return true;
			},
		);
	} finally {
		await server.close();
	}
});

test("discoverModels reports empty and invalid catalogs", async () => {
	const empty = await startFakeOpenAI({ emptyModels: true });
	try {
		await assert.rejects(
			() => discoverModels({ entryPoint: `${empty.url}/v1`, apiKey: "test" }),
			(error: unknown) => error instanceof DiscoveryError && error.kind === "empty",
		);
	} finally {
		await empty.close();
	}

	const invalid = await startFakeOpenAI({ invalidJson: true });
	try {
		await assert.rejects(
			() => discoverModels({ entryPoint: `${invalid.url}/v1`, apiKey: "test" }),
			(error: unknown) => error instanceof DiscoveryError && error.kind === "parse",
		);
	} finally {
		await invalid.close();
	}
});

test("discoverModels follows cancellation", async () => {
	const server = await startFakeOpenAI({ delayMs: 200 });
	const controller = new AbortController();
	const pending = discoverModels({
		entryPoint: server.url,
		apiKey: "test",
		signal: controller.signal,
	});
	controller.abort();
	try {
		await assert.rejects(pending);
	} finally {
		await server.close();
	}
});
