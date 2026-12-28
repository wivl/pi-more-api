import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	loadConfig,
	removeProvider,
	saveConfig,
	upsertProvider,
} from "../src/config.ts";
import { discoverModels, type DiscoverModelsResult } from "../src/endpoint.ts";
import { createProxyFetch, normalizeProxy } from "../src/proxy.ts";
import {
	closeAllMoreApiProviders,
	registerMoreApiProvider,
	unregisterMoreApiProvider,
} from "../src/provider.ts";
import type { MoreApiConfig, MoreApiProvider } from "../src/types.ts";
import { MoreApiWizard, type WizardDiscoveryInput, type WizardResult } from "../src/ui/wizard.ts";

const PROVIDER_COMMAND = "more-api";
const LIST_COMMAND = "more-api-list";

export default function moreApiExtension(pi: ExtensionAPI): void {
	const startupWarnings: string[] = [];
	const startup = loadConfig();
	if (startup.warning) startupWarnings.push(startup.warning);

	for (const provider of startup.config.providers) {
		try {
			registerMoreApiProvider(pi, provider);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			startupWarnings.push(`Could not register more-api provider "${provider.name}": ${message}`);
		}
	}

	pi.on("session_start", (_event, ctx) => {
		for (const warning of startupWarnings.splice(0)) {
			ctx.ui.notify(warning, "warning");
		}
	});

	pi.on("session_shutdown", async () => {
		await closeAllMoreApiProviders();
	});

	const reloadState = (ctx: ExtensionContext): MoreApiConfig => {
		const loaded = loadConfig();
		if (loaded.warning) ctx.ui.notify(loaded.warning, "warning");
		return loaded.config;
	};

	const takenProviderIds = (ctx: ExtensionContext, config: MoreApiConfig): string[] => {
		const ids = new Set<string>(config.providers.map((provider) => provider.id));
		for (const id of ctx.modelRegistry.getRegisteredProviderIds()) ids.add(id);
		for (const model of ctx.modelRegistry.getAll()) ids.add(model.provider);
		return [...ids];
	};

	const discoverThroughProxy = async (input: WizardDiscoveryInput): Promise<DiscoverModelsResult> => {
		const proxy = normalizeProxy(input.proxy);
		const handle = proxy ? createProxyFetch(proxy) : undefined;
		try {
			return await discoverModels({
				entryPoint: input.entryPoint,
				api: input.api,
				apiKey: input.apiKey,
				...(handle ? { fetchImpl: handle.fetch } : {}),
				signal: input.signal,
			});
		} finally {
			await handle?.close().catch(() => undefined);
		}
	};

	const commitProvider = async (provider: MoreApiProvider): Promise<void> => {
		const current = loadConfig();
		const previous = current.config.providers.find((entry) => entry.id === provider.id);
		const next = upsertProvider(current.config, provider);

		try {
			registerMoreApiProvider(pi, provider);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`Pi rejected the provider registration: ${message}`);
		}

		try {
			saveConfig(next);
		} catch (error) {
			// Roll back the in-memory registration so it matches the file.
			try {
				if (previous) registerMoreApiProvider(pi, previous);
				else unregisterMoreApiProvider(pi, provider.id);
			} catch {
				unregisterMoreApiProvider(pi, provider.id);
			}
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`Could not write more-api.json: ${message}`);
		}
	};

	const runWizard = async (
		ctx: ExtensionCommandContext,
		initial?: MoreApiProvider,
	): Promise<WizardResult | undefined> => {
		const config = reloadState(ctx);
		const existingIds = takenProviderIds(ctx, config);

		return ctx.ui.custom<WizardResult | undefined>(
			(tui, theme, keybindings, done) =>
				new MoreApiWizard({
					tui,
					theme,
					keybindings,
					done,
					existingIds,
					...(initial ? { initial } : {}),
					discover: discoverThroughProxy,
					onSave: commitProvider,
				}),
			{
				blocked: {
					kind: "auth",
					message: initial ? "Editing API provider" : "Adding API provider",
				},
			},
		);
	};

	const maybeUseNewModel = async (
		ctx: ExtensionCommandContext,
		result: WizardResult,
	): Promise<void> => {
		if (!result.isNew || result.provider.models.length === 0) return;
		const modelId = result.provider.models[0];
		if (!modelId) return;

		const useNow = await ctx.ui.confirm(
			"Use this API now?",
			`Switch the current model to ${result.provider.id}/${modelId}?`,
		);
		if (!useNow) return;

		const model = ctx.modelRegistry.find(result.provider.id, modelId);
		if (!model) {
			ctx.ui.notify(
				`${result.provider.id}/${modelId} is registered but not selectable yet. Use /model after the next refresh.`,
				"warning",
			);
			return;
		}

		try {
			const switched = await pi.setModel(model);
			if (!switched) {
				ctx.ui.notify("Could not switch model: the provider has no configured auth.", "error");
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Could not switch model: ${message}`, "error");
		}
	};

	const addFlow = async (ctx: ExtensionCommandContext): Promise<void> => {
		const result = await runWizard(ctx);
		if (!result) return;
		const count = result.provider.models.length;
		ctx.ui.notify(
			`Added ${result.provider.name} (${result.provider.id}) with ${count} model${count === 1 ? "" : "s"}.`,
			"info",
		);
		await maybeUseNewModel(ctx, result);
	};

	const editFlow = async (ctx: ExtensionCommandContext, provider: MoreApiProvider): Promise<void> => {
		const result = await runWizard(ctx, provider);
		if (!result) return;
		ctx.ui.notify(`Updated ${result.provider.name} (${result.provider.id}).`, "info");
	};

	const deleteFlow = async (ctx: ExtensionCommandContext, provider: MoreApiProvider): Promise<void> => {
		const confirmed = await ctx.ui.confirm(
			"Delete API provider?",
			`Remove "${provider.name}" (${provider.id}) and its stored API key?`,
		);
		if (!confirmed) return;

		const config = reloadState(ctx);
		const next = removeProvider(config, provider.id);

		try {
			unregisterMoreApiProvider(pi, provider.id);
			saveConfig(next);
			ctx.ui.notify(`Deleted ${provider.name} (${provider.id}).`, "info");
		} catch (error) {
			try {
				registerMoreApiProvider(pi, provider);
			} catch {
				// Best-effort rollback only.
			}
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Could not delete provider: ${message}`, "error");
		}
	};

	const manageFlow = async (ctx: ExtensionCommandContext): Promise<void> => {
		const config = reloadState(ctx);
		if (config.providers.length === 0) {
			ctx.ui.notify(`No APIs configured by more-api. Run /${PROVIDER_COMMAND} to add one.`, "info");
			return;
		}

		const labels = new Map<string, MoreApiProvider>();
		for (const [index, provider] of config.providers.entries()) {
			labels.set(
				`${index + 1}. ${provider.name}  ·  ${provider.id}  ·  ${provider.models.length} model${provider.models.length === 1 ? "" : "s"}`,
				provider,
			);
		}

		const choice = await ctx.ui.select("more-api providers", [...labels.keys()]);
		if (!choice) return;
		const provider = labels.get(choice);
		if (!provider) return;

		const action = await ctx.ui.select(`Manage ${provider.name}`, ["Edit", "Delete", "Cancel"]);
		if (action === "Edit") {
			await editFlow(ctx, provider);
		} else if (action === "Delete") {
			await deleteFlow(ctx, provider);
		}
	};

	pi.registerCommand(PROVIDER_COMMAND, {
		description: "Add an OpenAI- or Anthropic-compatible API provider (use /more-api list to manage)",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui" || !ctx.hasUI) {
				ctx.ui.notify(`/${PROVIDER_COMMAND} requires interactive mode.`, "error");
				return;
			}
			const subcommand = args.trim().toLowerCase();
			if (subcommand === "list" || subcommand === "manage") {
				await manageFlow(ctx);
				return;
			}
			await addFlow(ctx);
		},
	});

	pi.registerCommand(LIST_COMMAND, {
		description: "List, edit, or delete APIs configured by more-api",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui" || !ctx.hasUI) {
				ctx.ui.notify(`/${LIST_COMMAND} requires interactive mode.`, "error");
				return;
			}
			await manageFlow(ctx);
		},
	});
}
