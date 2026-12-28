import assert from "node:assert/strict";
import test from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	KeybindingsManager,
	TUI_KEYBINDINGS,
	visibleWidth,
	type TUI,
} from "@earendil-works/pi-tui";
import type { DiscoverModelsResult } from "../src/endpoint.ts";
import type { MoreApiProvider } from "../src/types.ts";
import { MoreApiWizard, type WizardResult } from "../src/ui/wizard.ts";

const theme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

const tui = {
	requestRender() {},
} as unknown as TUI;

const keybindings = new KeybindingsManager(TUI_KEYBINDINGS);

function type(wizard: MoreApiWizard, text: string): void {
	for (const char of text) wizard.handleInput(char);
}

function flush(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

test("wizard collects a provider and saves it", async () => {
	let result: WizardResult | undefined;
	let saved: MoreApiProvider | undefined;
	const discovery: DiscoverModelsResult = {
		baseUrl: "https://api.example.com/v1",
		modelsUrl: "https://api.example.com/v1/models",
		modelIds: ["model-a", "model-b"],
		usedFallback: false,
	};

	const wizard = new MoreApiWizard({
		tui,
		theme,
		keybindings,
		done: (value) => {
			result = value;
		},
		existingIds: ["openai", "test-api"],
		discover: async () => discovery,
		onSave: async (provider) => {
			saved = provider;
		},
	});

	try {
		assert.equal(wizard.render(80).length > 0, true);

		type(wizard, "Test API");
		wizard.handleInput("\r");
		wizard.handleInput("\r"); // keep OpenAI-compatible format

		type(wizard, "https://api.example.com");
		wizard.handleInput("\r");

		type(wizard, "sk-test");
		wizard.handleInput("\r");

		// Empty proxy -> direct connection, starts discovery.
		wizard.handleInput("\r");
		await flush();
		await flush();

		const modelsScreen = wizard.render(80);
		assert.ok(modelsScreen.some((line) => line.includes("Models")));

		// The provider id was suffixed because "test-api" already exists.
		wizard.handleInput("\r"); // models -> context window
		wizard.handleInput("\r"); // 256k -> max output
		wizard.handleInput("\r"); // 16k -> reasoning
		wizard.handleInput("\r"); // reasoning -> review

		const review = wizard.render(80);
		assert.ok(review.some((line) => line.includes("test-api-2")));
		assert.ok(review.some((line) => line.includes("model-a")));

		wizard.handleInput("\r"); // save
		await flush();
		await flush();

		assert.ok(result);
		assert.ok(saved);
		assert.equal(result?.isNew, true);
		assert.equal(result?.provider.id, "test-api-2");
		assert.equal(result?.provider.name, "Test API");
		assert.equal(result?.provider.api, "openai-completions");
		assert.equal(result?.provider.baseUrl, "https://api.example.com/v1");
		assert.deepEqual(result?.provider.models, ["model-a", "model-b"]);
		assert.equal(result?.provider.contextWindow, 256_000);
		assert.equal(result?.provider.maxTokens, 16_384);
		assert.equal(result?.provider.reasoning, false);

		for (const line of wizard.render(80)) {
			assert.ok(visibleWidth(line) <= 80);
		}
	} finally {
		wizard.dispose();
	}
});

test("wizard supports manual model ids after a discovery failure", async () => {
	let result: WizardResult | undefined;
	const wizard = new MoreApiWizard({
		tui,
		theme,
		keybindings,
		done: (value) => {
			result = value;
		},
		existingIds: [],
		discover: async () => {
			throw new Error("no /models endpoint");
		},
		onSave: async () => {},
	});

	try {
		type(wizard, "Manual API");
		wizard.handleInput("\r");
		wizard.handleInput("\r"); // keep OpenAI-compatible format
		type(wizard, "http://127.0.0.1:9999");
		wizard.handleInput("\r");
		type(wizard, "local-key");
		wizard.handleInput("\r");
		wizard.handleInput("\r"); // start discovery
		await flush();
		await flush();

		assert.ok(wizard.render(80).some((line) => line.includes("Could not fetch")));

		wizard.handleInput("m");
		type(wizard, "manual-model, second-model");
		wizard.handleInput("\r"); // manual -> context
		wizard.handleInput("\r"); // context -> max
		wizard.handleInput("\r"); // max -> reasoning
		wizard.handleInput("\r"); // reasoning -> review
		wizard.handleInput("\r"); // save
		await flush();
		await flush();

		assert.ok(result);
		assert.equal(result?.provider.baseUrl, "http://127.0.0.1:9999");
		assert.deepEqual(result?.provider.models, ["manual-model", "second-model"]);
	} finally {
		wizard.dispose();
	}
});

test("wizard selects and saves Anthropic Messages format", async () => {
	let result: WizardResult | undefined;
	let seenApi: string | undefined;
	const wizard = new MoreApiWizard({
		tui,
		theme,
		keybindings,
		done: (value) => {
			result = value;
		},
		existingIds: [],
		discover: async (input) => {
			seenApi = input.api;
			return {
				baseUrl: "https://api.example.com",
				modelsUrl: "https://api.example.com/v1/models",
				modelIds: ["claude-test"],
				usedFallback: false,
			};
		},
		onSave: async () => {},
	});

	try {
		type(wizard, "Claude API");
		wizard.handleInput("\r");
		wizard.handleInput(" "); // toggle to Anthropic Messages
		assert.ok(wizard.render(80).some((line) => line.includes("Anthropic Messages")));
		wizard.handleInput("\r");

		type(wizard, "https://api.example.com/v1/messages");
		wizard.handleInput("\r");
		type(wizard, "sk-ant-test");
		wizard.handleInput("\r");
		wizard.handleInput("\r"); // start discovery
		await flush();
		await flush();

		assert.equal(seenApi, "anthropic-messages");
		wizard.handleInput("\r"); // models -> context
		wizard.handleInput("\r"); // context -> max
		wizard.handleInput("\r"); // max -> reasoning
		wizard.handleInput("\r"); // reasoning -> review
		assert.ok(wizard.render(80).some((line) => line.includes("Anthropic Messages")));

		wizard.handleInput("\r"); // save
		await flush();
		await flush();

		assert.ok(result);
		assert.equal(result?.provider.api, "anthropic-messages");
		assert.equal(result?.provider.baseUrl, "https://api.example.com");
		assert.deepEqual(result?.provider.models, ["claude-test"]);
	} finally {
		wizard.dispose();
	}
});
