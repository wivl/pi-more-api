import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	escapeConfigValue,
	getConfigPath,
	loadConfig,
	maskApiKey,
	saveConfig,
	slugify,
	uniqueProviderId,
	upsertProvider,
	validateProvider,
} from "../src/config.ts";
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, type MoreApiProvider } from "../src/types.ts";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pi-more-api-test-"));
}

function provider(overrides: Partial<MoreApiProvider> = {}): MoreApiProvider {
	return {
		id: "my-api",
		name: "My API",
		api: "openai-completions",
		baseUrl: "https://api.example.com/v1",
		apiKey: "sk-test-key",
		models: ["model-a", "model-b"],
		contextWindow: 256_000,
		maxTokens: 16_384,
		reasoning: false,
		createdAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

test("slugify produces stable provider ids", () => {
	assert.equal(slugify("My OpenAI API"), "my-openai-api");
	assert.equal(slugify("  Groq / Fast  "), "groq-fast");
	assert.equal(slugify("123"), "api-123");
	assert.equal(slugify("!!!"), "api");
});

test("uniqueProviderId appends a suffix", () => {
	assert.equal(uniqueProviderId("my-api", []), "my-api");
	assert.equal(uniqueProviderId("my-api", ["my-api"]), "my-api-2");
	assert.equal(uniqueProviderId("my-api", ["my-api", "my-api-2"]), "my-api-3");
});

test("escapeConfigValue escapes Pi config interpolation", () => {
	assert.equal(escapeConfigValue("sk-plain"), "sk-plain");
	assert.equal(escapeConfigValue("sk-$secret"), "sk-$$secret");
	assert.equal(escapeConfigValue("!command"), "$!command");
	assert.equal(escapeConfigValue("$FOO"), "$$FOO");
});

test("maskApiKey keeps only a short prefix and suffix", () => {
	assert.equal(maskApiKey("sk-1234567890"), "sk-1…7890");
	assert.equal(maskApiKey("abc"), "••••");
	assert.equal(maskApiKey("12345678"), "••••••••");
});

test("saveConfig/loadConfig round-trip", () => {
	const dir = tempDir();
	try {
		const value = provider({ proxy: "http://127.0.0.1:7890" });
		const path = saveConfig({ version: 1, providers: [value] }, dir);
		assert.equal(path, getConfigPath(dir));
		assert.match(readFileSync(path, "utf8"), /"my-api"/);

		const loaded = loadConfig(dir);
		assert.equal(loaded.warning, undefined);
		assert.deepEqual(loaded.config.providers, [value]);

		if (process.platform !== "win32") {
			assert.equal(statSync(path).mode & 0o777, 0o600);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loadConfig applies defaults to older entries", () => {
	const dir = tempDir();
	try {
		writeFileSync(
			getConfigPath(dir),
			JSON.stringify({
				version: 1,
				providers: [
					{
						id: "old",
						name: "Old",
						baseUrl: "http://127.0.0.1:11434/v1",
						apiKey: "local",
						models: ["m"],
					},
				],
			}),
		);
		const loaded = loadConfig(dir);
		assert.equal(loaded.warning, undefined);
		assert.equal(loaded.config.providers[0]?.api, "openai-completions");
		assert.equal(loaded.config.providers[0]?.contextWindow, DEFAULT_CONTEXT_WINDOW);
		assert.equal(loaded.config.providers[0]?.maxTokens, DEFAULT_MAX_TOKENS);
		assert.equal(loaded.config.providers[0]?.reasoning, false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loadConfig preserves the Anthropic API format and aliases", () => {
	const dir = tempDir();
	try {
		writeFileSync(
			getConfigPath(dir),
			JSON.stringify({
				version: 1,
				providers: [
					provider({ id: "claude", name: "Claude", api: "anthropic-messages" }),
					provider({ id: "legacy", name: "Legacy", api: "anthropic" as never }),
				],
			}),
		);
		const loaded = loadConfig(dir);
		assert.equal(loaded.warning, undefined);
		assert.equal(loaded.config.providers.find((entry) => entry.id === "claude")?.api, "anthropic-messages");
		assert.equal(loaded.config.providers.find((entry) => entry.id === "legacy")?.api, "anthropic-messages");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loadConfig warns on invalid JSON", () => {
	const dir = tempDir();
	try {
		writeFileSync(getConfigPath(dir), "{invalid");
		const loaded = loadConfig(dir);
		assert.match(loaded.warning ?? "", /Could not read/);
		assert.deepEqual(loaded.config.providers, []);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("upsertProvider replaces by id and sorts by name", () => {
	const a = provider({ id: "a", name: "Zeta" });
	const b = provider({ id: "b", name: "Alpha" });
	const next = upsertProvider({ version: 1, providers: [a] }, b);
	assert.deepEqual(
		next.providers.map((entry) => entry.id),
		["b", "a"],
	);
	const replaced = upsertProvider(next, provider({ id: "a", name: "Zeta", models: ["new-model"] }));
	assert.deepEqual(replaced.providers.find((entry) => entry.id === "a")?.models, ["new-model"]);
});

test("validateProvider rejects bad values", () => {
	assert.throws(() => validateProvider(provider({ id: "Bad ID" })), /Invalid provider id/);
	assert.throws(() => validateProvider(provider({ models: [] })), /at least one model/);
	assert.throws(() => validateProvider(provider({ apiKey: "" })), /API key/);
	assert.throws(() => validateProvider(provider({ contextWindow: 10 })), /Context window/);
	assert.throws(() => validateProvider(provider({ maxTokens: 0 })), /Max output tokens/);
	assert.throws(
		() => validateProvider(provider({ proxy: "socks5://127.0.0.1:1080" })),
		/Unsupported proxy protocol/,
	);
	assert.throws(
		() => validateProvider(provider({ contextWindow: 5000, maxTokens: 6000 })),
		/Max output tokens cannot exceed/,
	);
	assert.doesNotThrow(() => validateProvider(provider()));
});
