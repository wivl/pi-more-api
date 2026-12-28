import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	Input,
	Key,
	Loader,
	matchesKey,
	truncateToWidth,
	type KeybindingsManager,
	type TUI,
} from "@earendil-works/pi-tui";
import { maskApiKey, slugify, uniqueProviderId, validateProvider } from "../config.ts";
import {
	normalizeBaseUrlForApi,
	normalizeEntryPoint,
	type DiscoverModelsResult,
} from "../endpoint.ts";
import { maskProxyUrl, normalizeProxy } from "../proxy.ts";
import {
	DEFAULT_CONTEXT_WINDOW,
	DEFAULT_MAX_TOKENS,
	apiFormatLabel,
	normalizeApiFormat,
	type MoreApiFormat,
	type MoreApiProvider,
} from "../types.ts";
import { ModelPicker, type PickerTheme } from "./model-picker.ts";
import { SecretInput } from "./secret-input.ts";

type Step =
	| "name"
	| "apiFormat"
	| "endpoint"
	| "apiKey"
	| "proxy"
	| "fetching"
	| "fetchError"
	| "models"
	| "manualModels"
	| "contextWindow"
	| "maxTokens"
	| "reasoning"
	| "review"
	| "saving";

const STEP_NUMBER: Record<Step, number> = {
	name: 1,
	apiFormat: 2,
	endpoint: 3,
	apiKey: 4,
	proxy: 5,
	fetching: 6,
	fetchError: 6,
	models: 6,
	manualModels: 6,
	contextWindow: 7,
	maxTokens: 8,
	reasoning: 9,
	review: 10,
	saving: 10,
};

const TOTAL_STEPS = 10;

export interface WizardDiscoveryInput {
	entryPoint: string;
	api: MoreApiFormat;
	apiKey: string;
	proxy?: string;
	signal: AbortSignal;
}

export interface WizardOptions {
	tui: TUI;
	theme: Theme;
	keybindings: KeybindingsManager;
	done: (result: WizardResult | undefined) => void;
	existingIds: Iterable<string>;
	initial?: MoreApiProvider;
	discover(input: WizardDiscoveryInput): Promise<DiscoverModelsResult>;
	onSave(provider: MoreApiProvider): Promise<void>;
}

export interface WizardResult {
	provider: MoreApiProvider;
	isNew: boolean;
}

function inputTheme(theme: Theme) {
	return (text: string) => theme.fg("dim", text);
}

export class MoreApiWizard {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly keybindings: KeybindingsManager;
	private readonly doneCallback: (result: WizardResult | undefined) => void;
	private readonly existingIds: string[];
	private readonly initial: MoreApiProvider | undefined;
	private readonly discover: WizardOptions["discover"];
	private readonly onSave: WizardOptions["onSave"];
	private readonly pickerTheme: PickerTheme;

	private step: Step = "name";
	private error: string | undefined;
	private providerId = "";
	private api: MoreApiFormat = "openai-completions";
	private entryPoint = "";
	private resolvedBaseUrl: string | undefined;
	private proxy: string | undefined;
	private models: string[] = [];
	private selected = new Set<string>();
	private modelsSource: "picker" | "manual" = "picker";
	private contextWindow = DEFAULT_CONTEXT_WINDOW;
	private maxTokens = DEFAULT_MAX_TOKENS;
	private reasoning = false;
	private focusedValue = false;

	private abortController: AbortController | undefined;
	private picker: ModelPicker | undefined;
	private loader: Loader | undefined;

	private readonly nameInput: Input;
	private readonly endpointInput: Input;
	private readonly apiKeyInput: SecretInput;
	private readonly proxyInput: Input;
	private readonly manualModelsInput: Input;
	private readonly contextWindowInput: Input;
	private readonly maxTokensInput: Input;

	constructor(options: WizardOptions) {
		this.tui = options.tui;
		this.theme = options.theme;
		this.keybindings = options.keybindings;
		this.doneCallback = options.done;
		this.existingIds = [...options.existingIds];
		this.initial = options.initial;
		this.discover = options.discover;
		this.onSave = options.onSave;

		this.pickerTheme = {
			accent: (text) => this.theme.fg("accent", text),
			text: (text) => this.theme.fg("text", text),
			muted: (text) => this.theme.fg("muted", text),
			dim: (text) => this.theme.fg("dim", text),
			success: (text) => this.theme.fg("success", text),
			warning: (text) => this.theme.fg("warning", text),
			error: (text) => this.theme.fg("error", text),
			bold: (text) => this.theme.bold(text),
		};

		const initial = this.initial;
		this.providerId = initial?.id ?? "";
		this.api = normalizeApiFormat(initial?.api);
		this.entryPoint = initial?.baseUrl ?? "";
		this.proxy = initial?.proxy;
		this.contextWindow = initial?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
		this.maxTokens = initial?.maxTokens ?? DEFAULT_MAX_TOKENS;
		this.reasoning = initial?.reasoning ?? false;

		const placeholderStyle = inputTheme(this.theme);

		this.nameInput = new Input({
			prompt: "> ",
			placeholder: "My API",
			placeholderStyle,
		});
		this.nameInput.setValue(initial?.name ?? "");

		this.endpointInput = new Input({
			prompt: "> ",
			placeholder: "https://api.example.com/v1",
			placeholderStyle,
		});
		this.endpointInput.setValue(initial?.baseUrl ?? "");

		this.apiKeyInput = new SecretInput({
			prompt: "> ",
			placeholder: initial ? "leave empty to keep the current key" : "sk-...",
			placeholderStyle,
		});

		this.proxyInput = new Input({
			prompt: "> ",
			placeholder: initial?.proxy ?? "http://127.0.0.1:7890 (optional)",
			placeholderStyle,
		});
		this.proxyInput.setValue(initial?.proxy ?? "");

		this.manualModelsInput = new Input({
			prompt: "> ",
			placeholder: "model-a, model-b",
			placeholderStyle,
		});

		this.contextWindowInput = new Input({
			prompt: "> ",
			placeholder: String(DEFAULT_CONTEXT_WINDOW),
			placeholderStyle,
		});
		this.contextWindowInput.setValue(String(this.contextWindow));

		this.maxTokensInput = new Input({
			prompt: "> ",
			placeholder: String(DEFAULT_MAX_TOKENS),
			placeholderStyle,
		});
		this.maxTokensInput.setValue(String(this.maxTokens));

		this.bindInputs();
		this.focusActiveInput();
	}

	private bindInputs(): void {
		this.nameInput.onSubmit = () => this.submitName();
		this.nameInput.onEscape = () => this.cancel();

		this.endpointInput.onSubmit = () => this.submitEndpoint();
		this.endpointInput.onEscape = () => this.setStep("apiFormat");

		this.apiKeyInput.onSubmit = () => this.submitApiKey();
		this.apiKeyInput.onEscape = () => this.setStep("endpoint");
		this.apiKeyInput.onChange = () => this.tui.requestRender();

		this.proxyInput.onSubmit = () => this.submitProxy();
		this.proxyInput.onEscape = () => this.setStep("apiKey");

		this.manualModelsInput.onSubmit = () => this.submitManualModels();
		this.manualModelsInput.onEscape = () => this.setStep(this.modelsSource === "picker" ? "models" : "fetchError");

		this.contextWindowInput.onSubmit = () => this.submitContextWindow();
		this.contextWindowInput.onEscape = () => this.setStep(this.modelsSource === "picker" ? "models" : "manualModels");

		this.maxTokensInput.onSubmit = () => this.submitMaxTokens();
		this.maxTokensInput.onEscape = () => this.setStep("contextWindow");
	}

	get focused(): boolean {
		return this.focusedValue;
	}

	set focused(value: boolean) {
		this.focusedValue = value;
		this.focusActiveInput();
	}

	private activeInput(): Input | SecretInput | undefined {
		switch (this.step) {
			case "name":
				return this.nameInput;
			case "endpoint":
				return this.endpointInput;
			case "apiKey":
				return this.apiKeyInput;
			case "proxy":
				return this.proxyInput;
			case "manualModels":
				return this.manualModelsInput;
			case "contextWindow":
				return this.contextWindowInput;
			case "maxTokens":
				return this.maxTokensInput;
			default:
				return undefined;
		}
	}

	private focusActiveInput(): void {
		const active = this.activeInput();
		this.nameInput.focused = this.focusedValue && active === this.nameInput;
		this.endpointInput.focused = this.focusedValue && active === this.endpointInput;
		this.apiKeyInput.focused = this.focusedValue && active === this.apiKeyInput;
		this.proxyInput.focused = this.focusedValue && active === this.proxyInput;
		this.manualModelsInput.focused = this.focusedValue && active === this.manualModelsInput;
		this.contextWindowInput.focused = this.focusedValue && active === this.contextWindowInput;
		this.maxTokensInput.focused = this.focusedValue && active === this.maxTokensInput;
	}

	private setStep(step: Step): void {
		if (this.step === "fetching" && step !== "fetching") {
			this.loader?.stop();
		}
		this.step = step;
		this.focusActiveInput();
		this.tui.requestRender();
	}

	private isConfirm(data: string): boolean {
		return (
			this.keybindings.matches(data, "tui.select.confirm") ||
			matchesKey(data, Key.enter) ||
			matchesKey(data, Key.return)
		);
	}

	private isCancel(data: string): boolean {
		return (
			this.keybindings.matches(data, "tui.select.cancel") ||
			matchesKey(data, Key.escape) ||
			matchesKey(data, Key.esc)
		);
	}

	private cancel(): void {
		this.abortController?.abort();
		this.loader?.stop();
		this.doneCallback(undefined);
	}

	private effectiveApiKey(): string {
		return this.apiKeyInput.getValue() || this.initial?.apiKey || "";
	}

	private selectedModelIds(): string[] {
		return this.models.filter((id) => this.selected.has(id));
	}

	private submitName(): void {
		const name = this.nameInput.getValue().trim();
		if (!name) {
			this.error = "Name must not be empty.";
			this.tui.requestRender();
			return;
		}
		if (!this.initial) {
			this.providerId = uniqueProviderId(slugify(name), this.existingIds);
		}
		this.error = undefined;
		this.setStep("apiFormat");
	}

	private submitEndpoint(): void {
		try {
			this.entryPoint = normalizeEntryPoint(this.endpointInput.getValue());
		} catch (error) {
			this.error = error instanceof Error ? error.message : String(error);
			this.tui.requestRender();
			return;
		}
		this.error = undefined;
		this.setStep("apiKey");
	}

	private submitApiKey(): void {
		if (!this.effectiveApiKey()) {
			this.error = "API key must not be empty.";
			this.tui.requestRender();
			return;
		}
		this.error = undefined;
		this.setStep("proxy");
	}

	private submitProxy(): void {
		try {
			this.proxy = normalizeProxy(this.proxyInput.getValue());
		} catch (error) {
			this.error = error instanceof Error ? error.message : String(error);
			this.tui.requestRender();
			return;
		}
		this.step = "proxy";
		this.startDiscovery();
	}

	private startDiscovery(): void {
		this.abortController?.abort();
		const controller = new AbortController();
		this.abortController = controller;
		this.error = undefined;
		this.step = "fetching";
		this.focusActiveInput();

		this.loader ??= new Loader(
			this.tui,
			(text) => this.theme.fg("accent", text),
			(text) => this.theme.fg("muted", text),
			"Fetching model ids…",
		);
		this.loader.start();
		this.tui.requestRender();

		void this.discover({
			entryPoint: this.entryPoint,
			api: this.api,
			apiKey: this.effectiveApiKey(),
			...(this.proxy ? { proxy: this.proxy } : {}),
			signal: controller.signal,
		})
			.then((result) => {
				if (controller.signal.aborted) return;
				this.loader?.stop();
				this.resolvedBaseUrl = result.baseUrl;
				this.models = result.modelIds;

				const existing = this.initial?.models.filter((id) => result.modelIds.includes(id)) ?? [];
				const initialSelection = existing.length > 0 ? existing : result.modelIds;
				this.selected = new Set(initialSelection);
				this.modelsSource = "picker";

				this.picker = new ModelPicker({
					items: this.models,
					selected: initialSelection,
					theme: this.pickerTheme,
				});
				this.picker.onSubmit = (ids) => {
					this.selected = new Set(ids);
					this.error = undefined;
					this.setStep("contextWindow");
				};
				this.picker.onCancel = () => this.setStep("proxy");

				this.setStep("models");
			})
			.catch((error: unknown) => {
				if (controller.signal.aborted) return;
				this.loader?.stop();
				const message = error instanceof Error ? error.message : String(error);
				this.error = message;
				this.step = "fetchError";
				this.focusActiveInput();
				this.tui.requestRender();
			});
	}

	private submitManualModels(): void {
		const ids = [
			...new Set(
				this.manualModelsInput
					.getValue()
					.split(/[\s,]+/)
					.map((id) => id.trim())
					.filter(Boolean),
			),
		];
		if (ids.length === 0) {
			this.error = "Enter at least one model id.";
			this.tui.requestRender();
			return;
		}

		this.resolvedBaseUrl = normalizeBaseUrlForApi(this.entryPoint, this.api);
		this.models = ids;
		this.selected = new Set(ids);
		this.modelsSource = "manual";
		this.error = undefined;
		this.setStep("contextWindow");
	}

	private submitContextWindow(): void {
		const value = Number.parseInt(this.contextWindowInput.getValue().trim(), 10);
		if (!Number.isInteger(value) || value < 1024) {
			this.error = "Context window must be an integer of at least 1024 tokens.";
			this.tui.requestRender();
			return;
		}
		this.contextWindow = value;
		this.error = undefined;
		this.setStep("maxTokens");
	}

	private submitMaxTokens(): void {
		const value = Number.parseInt(this.maxTokensInput.getValue().trim(), 10);
		if (!Number.isInteger(value) || value < 1) {
			this.error = "Max output tokens must be a positive integer.";
			this.tui.requestRender();
			return;
		}
		if (value > this.contextWindow) {
			this.error = "Max output tokens cannot exceed the context window.";
			this.tui.requestRender();
			return;
		}
		this.maxTokens = value;
		this.error = undefined;
		this.setStep("reasoning");
	}

	private keepExistingModels(): void {
		if (!this.initial) return;
		this.resolvedBaseUrl = normalizeBaseUrlForApi(this.entryPoint, this.api);
		this.models = [...this.initial.models];
		this.selected = new Set(this.initial.models);
		this.modelsSource = "manual";
		this.error = undefined;
		this.setStep("contextWindow");
	}

	private buildProvider(): MoreApiProvider {
		return {
			id: this.providerId,
			name: this.nameInput.getValue().trim(),
			api: this.api,
			baseUrl: this.resolvedBaseUrl ?? normalizeBaseUrlForApi(this.entryPoint, this.api),
			apiKey: this.effectiveApiKey(),
			...(this.proxy ? { proxy: this.proxy } : {}),
			models: this.selectedModelIds(),
			contextWindow: this.contextWindow,
			maxTokens: this.maxTokens,
			reasoning: this.reasoning,
			createdAt: this.initial?.createdAt ?? new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
	}

	private async save(): Promise<void> {
		let provider: MoreApiProvider;
		try {
			provider = this.buildProvider();
			validateProvider(provider);
		} catch (error) {
			this.error = error instanceof Error ? error.message : String(error);
			this.tui.requestRender();
			return;
		}

		this.error = undefined;
		this.step = "saving";
		this.focusActiveInput();
		this.tui.requestRender();

		try {
			await this.onSave(provider);
			this.doneCallback({ provider, isNew: !this.initial });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.error = `Could not save provider: ${message}`;
			this.step = "review";
			this.focusActiveInput();
			this.tui.requestRender();
		}
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.ctrl("c"))) {
			this.cancel();
			return;
		}

		switch (this.step) {
			case "apiFormat": {
				if (this.isCancel(data)) {
					this.setStep("name");
				} else if (this.isConfirm(data)) {
					this.error = undefined;
					this.setStep("endpoint");
				} else if (
					matchesKey(data, Key.space) ||
					matchesKey(data, Key.left) ||
					matchesKey(data, Key.right) ||
					data === "1" ||
					data === "2"
				) {
					if (data === "1") this.api = "openai-completions";
					else if (data === "2") this.api = "anthropic-messages";
					else this.api = this.api === "anthropic-messages" ? "openai-completions" : "anthropic-messages";
				}
				break;
			}
			case "name":
			case "endpoint":
			case "apiKey":
			case "manualModels":
			case "contextWindow":
			case "maxTokens": {
				const input = this.activeInput();
				input?.handleInput(data);
				break;
			}
			case "proxy": {
				if (this.initial && matchesKey(data, Key.tab)) {
					try {
						this.proxy = normalizeProxy(this.proxyInput.getValue());
					} catch (error) {
						this.error = error instanceof Error ? error.message : String(error);
						break;
					}
					this.keepExistingModels();
					break;
				}
				this.proxyInput.handleInput(data);
				break;
			}
			case "fetching": {
				if (this.isCancel(data)) {
					this.abortController?.abort();
					this.loader?.stop();
					this.setStep("proxy");
				}
				break;
			}
			case "fetchError": {
				if (this.isConfirm(data)) {
					this.startDiscovery();
				} else if (this.isCancel(data)) {
					this.setStep("proxy");
				} else if (data === "m") {
					this.modelsSource = "manual";
					this.error = undefined;
					this.setStep("manualModels");
				} else if (data === "k" && this.initial) {
					this.keepExistingModels();
				}
				break;
			}
			case "models": {
				this.picker?.handleInput(data);
				break;
			}
			case "reasoning": {
				if (this.isCancel(data)) {
					this.setStep("maxTokens");
				} else if (
					matchesKey(data, Key.space) ||
					matchesKey(data, Key.left) ||
					matchesKey(data, Key.right) ||
					data === "y" ||
					data === "n"
				) {
					this.reasoning = data === "y" ? true : data === "n" ? false : !this.reasoning;
				} else if (this.isConfirm(data)) {
					this.error = undefined;
					this.setStep("review");
				}
				break;
			}
			case "review": {
				if (this.isConfirm(data)) {
					void this.save();
				} else if (this.isCancel(data)) {
					this.setStep("reasoning");
				}
				break;
			}
			case "saving":
				break;
		}

		this.tui.requestRender();
	}

	invalidate(): void {
		this.nameInput.invalidate();
		this.endpointInput.invalidate();
		this.apiKeyInput.invalidate();
		this.proxyInput.invalidate();
		this.manualModelsInput.invalidate();
		this.contextWindowInput.invalidate();
		this.maxTokensInput.invalidate();
		this.picker?.invalidate();
		this.loader?.invalidate();
	}

	dispose(): void {
		this.abortController?.abort();
		this.loader?.stop();
	}

	private pushLine(lines: string[], text: string, width: number): void {
		lines.push(truncateToWidth(text, width, ""));
	}

	private renderSummary(lines: string[], width: number): void {
		const add = (label: string, value: string) => {
			const line = `${this.theme.fg("muted", `${label}:`)} ${this.theme.fg("text", value)}`;
			this.pushLine(lines, line, width);
		};

		const stepNumber = STEP_NUMBER[this.step];
		if (stepNumber > 1 && this.nameInput.getValue().trim()) {
			add("Name", this.nameInput.getValue().trim());
		}
		if (stepNumber > 2) {
			add("Format", apiFormatLabel(this.api));
		}
		if (stepNumber > 3 && this.entryPoint) {
			add("Endpoint", this.entryPoint);
		}
		if (stepNumber > 4 && this.effectiveApiKey()) {
			add("API key", maskApiKey(this.effectiveApiKey()));
		}
		if (stepNumber > 5) {
			add("Proxy", maskProxyUrl(this.proxy) ?? "direct");
		}
		if (stepNumber > 6 && this.models.length > 0) {
			add("Models", `${this.selectedModelIds().length}/${this.models.length} selected`);
		}
	}

	private renderReview(lines: string[], width: number): void {
		const provider = this.buildProvider();
		const add = (label: string, value: string) => {
			const line = `${this.theme.fg("muted", `${label}:`)} ${this.theme.fg("text", value)}`;
			this.pushLine(lines, line, width);
		};

		add("Provider id", provider.id);
		add("Name", provider.name);
		add("API format", apiFormatLabel(provider.api));
		add("Base URL", provider.baseUrl);
		add("Proxy", maskProxyUrl(provider.proxy) ?? "direct");
		add("API key", maskApiKey(provider.apiKey));
		add("Context window", `${provider.contextWindow.toLocaleString()} tokens`);
		add("Max output", `${provider.maxTokens.toLocaleString()} tokens`);
		add("Reasoning", provider.reasoning ? "yes" : "no");
		add("Models", `${provider.models.length}`);
		for (const model of provider.models) {
			this.pushLine(lines, this.theme.fg("dim", `  • ${model}`), width);
		}
	}

	render(width: number): string[] {
		const lines: string[] = [];
		const border = this.theme.fg("border", "─".repeat(Math.max(1, width)));
		lines.push(border);

		const title = this.initial
			? `Edit ${this.initial.name}`
			: "Add API provider";
		const counter = `(${STEP_NUMBER[this.step]}/${TOTAL_STEPS})`;
		this.pushLine(
			lines,
			`${this.theme.fg("accent", this.theme.bold(title))} ${this.theme.fg("dim", counter)}`,
			width,
		);
		lines.push("");

		if (this.step !== "review" && this.step !== "saving") {
			this.renderSummary(lines, width);
			if (this.step !== "name") lines.push("");
		}

		switch (this.step) {
			case "name": {
				this.pushLine(lines, this.theme.fg("text", "Name"), width);
				lines.push(...this.nameInput.render(width));
				break;
			}
			case "apiFormat": {
				this.pushLine(lines, this.theme.fg("text", "API format"), width);
				const formats: Array<[MoreApiFormat, string]> = [
					["openai-completions", "OpenAI-compatible (openai-completions)"],
					["anthropic-messages", "Anthropic Messages (anthropic-messages)"],
				];
				for (const [value, label] of formats) {
					const selected = this.api === value;
					const marker = selected ? "> [x]" : "  [ ]";
					this.pushLine(
						lines,
						selected
							? this.theme.fg("accent", `${marker} ${label}`)
							: this.theme.fg("dim", `${marker} ${label}`),
						width,
					);
				}
				break;
			}
			case "endpoint": {
				this.pushLine(lines, this.theme.fg("text", "Entry point (base URL)"), width);
				lines.push(...this.endpointInput.render(width));
				break;
			}
			case "apiKey": {
				this.pushLine(lines, this.theme.fg("text", "API key"), width);
				lines.push(...this.apiKeyInput.render(width));
				break;
			}
			case "proxy": {
				this.pushLine(lines, this.theme.fg("text", "HTTP proxy (optional)"), width);
				lines.push(...this.proxyInput.render(width));
				break;
			}
			case "fetching": {
				if (this.loader) lines.push(...this.loader.render(width));
				break;
			}
			case "fetchError": {
				this.pushLine(lines, this.theme.fg("error", "Could not fetch model ids"), width);
				if (this.error) {
					for (const line of this.error.split("\n")) {
						this.pushLine(lines, this.theme.fg("muted", line), width);
					}
				}
				break;
			}
			case "models": {
				if (this.picker) lines.push(...this.picker.render(width));
				break;
			}
			case "manualModels": {
				this.pushLine(lines, this.theme.fg("text", "Model ids (comma or space separated)"), width);
				lines.push(...this.manualModelsInput.render(width));
				break;
			}
			case "contextWindow": {
				this.pushLine(lines, this.theme.fg("text", "Context window (tokens)"), width);
				lines.push(...this.contextWindowInput.render(width));
				break;
			}
			case "maxTokens": {
				this.pushLine(lines, this.theme.fg("text", "Max output tokens"), width);
				lines.push(...this.maxTokensInput.render(width));
				break;
			}
			case "reasoning": {
				this.pushLine(lines, this.theme.fg("text", "Reasoning / thinking support?"), width);
				const no = this.reasoning ? "  [ ] No" : "> [x] No";
				const yes = this.reasoning ? "> [x] Yes" : "  [ ] Yes";
				const line = `${this.reasoning ? this.theme.fg("dim", no) : this.theme.fg("accent", no)}   ${
					this.reasoning ? this.theme.fg("accent", yes) : this.theme.fg("dim", yes)
				}`;
				this.pushLine(lines, line, width);
				break;
			}
			case "review": {
				this.renderReview(lines, width);
				break;
			}
			case "saving": {
				this.pushLine(lines, this.theme.fg("muted", "Saving provider…"), width);
				break;
			}
		}

		if (this.error && this.step !== "fetchError") {
			lines.push("");
			for (const line of this.error.split("\n")) {
				this.pushLine(lines, this.theme.fg("error", line), width);
			}
		}

		lines.push("");
		this.pushLine(lines, this.theme.fg("dim", this.hintForStep()), width);
		lines.push(border);
		return lines;
	}

	private hintForStep(): string {
		switch (this.step) {
			case "name":
				return "enter next · esc cancel";
			case "apiFormat":
				return "space/←/→ toggle · enter next · esc back";
			case "endpoint":
				return "enter fetch models next · esc back";
			case "apiKey":
				return "enter next · ctrl+r show/hide · esc back";
			case "proxy":
				return this.initial
					? "enter fetch models · tab keep current models · esc back"
					: "enter fetch models · esc back";
			case "fetching":
				return "esc cancel request";
			case "fetchError":
				return this.initial
					? "enter retry · m manual ids · k keep current models · esc back"
					: "enter retry · m manual ids · esc back";
			case "manualModels":
				return "enter next · esc back";
			case "contextWindow":
			case "maxTokens":
				return "enter next · esc back";
			case "reasoning":
				return "space toggle · enter next · esc back";
			case "review":
				return "enter save · esc back";
			case "saving":
				return "saving…";
			default:
				return "";
		}
	}
}
