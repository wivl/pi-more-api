import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

export interface FakeOpenAIOptions {
	models?: string[];
	requireKey?: string;
	delayMs?: number;
	emptyModels?: boolean;
	invalidJson?: boolean;
	/** Restrict the model catalog to one path. Default: both /models and /v1/models. */
	modelsPath?: "/models" | "/v1/models";
}

export interface RecordedRequest {
	method: string | undefined;
	url: string | undefined;
	authorization: string | undefined;
	xApiKey: string | undefined;
	anthropicVersion: string | undefined;
}

export interface FakeOpenAIServer {
	url: string;
	port: number;
	requests: RecordedRequest[];
	close(): Promise<void>;
}

async function readBody(request: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks).toString("utf8");
}

function json(response: ServerResponse, status: number, value: unknown): void {
	response.writeHead(status, { "content-type": "application/json" });
	response.end(JSON.stringify(value));
}

export async function startFakeOpenAI(options: FakeOpenAIOptions = {}): Promise<FakeOpenAIServer> {
	const models = options.models ?? ["fake-chat", "fake-reasoning"];
	const requests: RecordedRequest[] = [];

	const server = createServer((request, response) => {
		const xApiKey = request.headers["x-api-key"];
		const anthropicVersion = request.headers["anthropic-version"];
		requests.push({
			method: request.method,
			url: request.url,
			authorization: request.headers.authorization,
			xApiKey: Array.isArray(xApiKey) ? xApiKey.join(",") : xApiKey,
			anthropicVersion: Array.isArray(anthropicVersion) ? anthropicVersion.join(",") : anthropicVersion,
		});

		const handle = async () => {
			if (options.delayMs) {
				await new Promise((resolve) => setTimeout(resolve, options.delayMs));
			}

			if (options.requireKey && request.headers.authorization !== `Bearer ${options.requireKey}`) {
				json(response, 401, { error: { message: "invalid api key" } });
				return;
			}

			const url = new URL(request.url ?? "/", "http://localhost");
			const isModelsRequest =
				options.modelsPath === "/v1/models"
					? url.pathname === "/v1/models"
					: options.modelsPath === "/models"
						? url.pathname === "/models"
						: url.pathname.endsWith("/models");
			if (isModelsRequest) {
				if (options.invalidJson) {
					response.writeHead(200, { "content-type": "application/json" });
					response.end("{not json");
					return;
				}
				const data = options.emptyModels ? [] : models.map((id) => ({ id, object: "model", owned_by: "fake" }));
				json(response, 200, { object: "list", data });
				return;
			}

			if (url.pathname.endsWith("/chat/completions")) {
				const bodyText = await readBody(request);
				let stream = false;
				let model = "fake-chat";
				try {
					const body = JSON.parse(bodyText) as { stream?: boolean; model?: string };
					stream = body.stream === true;
					model = body.model ?? model;
				} catch {
					// Ignore malformed bodies in the fake server.
				}

				if (!stream) {
					json(response, 200, {
						id: "chatcmpl-fake",
						object: "chat.completion",
						created: Math.floor(Date.now() / 1000),
						model,
						choices: [
							{
								index: 0,
								message: { role: "assistant", content: "Hello from fake OpenAI." },
								finish_reason: "stop",
							},
						],
						usage: { prompt_tokens: 1, completion_tokens: 4, total_tokens: 5 },
					});
					return;
				}

				response.writeHead(200, {
					"content-type": "text/event-stream",
					"cache-control": "no-cache",
					connection: "keep-alive",
				});
				const created = Math.floor(Date.now() / 1000);
				const chunks = [
					{
						id: "chatcmpl-fake",
						object: "chat.completion.chunk",
						created,
						model,
						choices: [{ index: 0, delta: { role: "assistant", content: "Hello" }, finish_reason: null }],
					},
					{
						id: "chatcmpl-fake",
						object: "chat.completion.chunk",
						created,
						model,
						choices: [{ index: 0, delta: { content: " from fake OpenAI." }, finish_reason: null }],
					},
					{
						id: "chatcmpl-fake",
						object: "chat.completion.chunk",
						created,
						model,
						choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
						usage: { prompt_tokens: 1, completion_tokens: 4, total_tokens: 5 },
					},
				];
				for (const chunk of chunks) {
					response.write(`data: ${JSON.stringify(chunk)}\n\n`);
				}
				response.write("data: [DONE]\n\n");
				response.end();
				return;
			}

			json(response, 404, { error: { message: `not found: ${url.pathname}` } });
		};

		void handle().catch((error: unknown) => {
			json(response, 500, { error: { message: error instanceof Error ? error.message : String(error) } });
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});

	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("Could not determine fake server address");
	}

	return {
		url: `http://127.0.0.1:${address.port}`,
		port: address.port,
		requests,
		async close() {
			await new Promise<void>((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
			});
		},
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const server = await startFakeOpenAI({
		models: process.env.FAKE_MODELS?.split(",").filter(Boolean) ?? undefined,
	});
	console.log(`Fake OpenAI server: ${server.url}/v1`);
	console.log(`Models: ${(process.env.FAKE_MODELS ?? "fake-chat,fake-reasoning").split(",").join(", ")}`);
	console.log("Press Ctrl+C to stop.");
	process.on("SIGINT", () => {
		void server.close().then(() => process.exit(0));
	});
}
