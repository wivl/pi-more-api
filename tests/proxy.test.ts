import assert from "node:assert/strict";
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect as netConnect } from "node:net";
import test from "node:test";
import { discoverModels } from "../src/endpoint.ts";
import { createProxyFetch, maskProxyUrl, normalizeProxy } from "../src/proxy.ts";
import { startFakeOpenAI } from "./fixtures/fake-openai.ts";

test("normalizeProxy accepts host:port and http(s) URLs", () => {
	assert.equal(normalizeProxy("127.0.0.1:7890"), "http://127.0.0.1:7890");
	assert.equal(normalizeProxy("  http://127.0.0.1:7890/  "), "http://127.0.0.1:7890");
	assert.equal(normalizeProxy("http://user:pass@127.0.0.1:7890"), "http://user:pass@127.0.0.1:7890");
	assert.equal(normalizeProxy(""), undefined);
	assert.equal(normalizeProxy(undefined), undefined);
	assert.throws(() => normalizeProxy("socks5://127.0.0.1:1080"), /Unsupported proxy protocol/);
	assert.throws(() => normalizeProxy("http://"), /Invalid proxy URL/);
	assert.throws(
		() => normalizeProxy("http://user:secret@"),
		(error: unknown) => !String(error).includes("secret"),
	);
});

test("maskProxyUrl hides proxy credentials", () => {
	assert.equal(maskProxyUrl("http://127.0.0.1:7890"), "http://127.0.0.1:7890");
	assert.equal(maskProxyUrl("http://user:password@127.0.0.1:7890"), "http://***:***@127.0.0.1:7890");
	assert.equal(maskProxyUrl("https://user@proxy.example.com:8443"), "https://***@proxy.example.com:8443");
	assert.equal(maskProxyUrl(undefined), undefined);
});

interface TestProxy {
	url: string;
	hits: number;
	close(): Promise<void>;
}

async function startTestProxy(): Promise<TestProxy> {
	let hits = 0;
	const server: Server = createServer((incoming, outgoing) => {
		hits += 1;
		const raw = incoming.url ?? "";
		let target: URL;
		try {
			target = new URL(raw);
		} catch {
			outgoing.writeHead(400).end("expected an absolute URL");
			return;
		}
		const upstream = httpRequest(
			{
				hostname: target.hostname,
				port: target.port,
				path: `${target.pathname}${target.search}`,
				method: incoming.method,
				headers: {
					...incoming.headers,
					host: target.host,
				},
			},
			(upstreamResponse) => {
				outgoing.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
				upstreamResponse.pipe(outgoing);
			},
		);
		upstream.on("error", () => outgoing.writeHead(502).end("proxy upstream error"));
		incoming.pipe(upstream);
	});

	server.on("connect", (incoming, clientSocket, head) => {
		hits += 1;
		const [host, portText] = (incoming.url ?? "").split(":");
		const port = Number.parseInt(portText ?? "80", 10);
		const upstream = netConnect(port, host ?? "127.0.0.1", () => {
			clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
			if (head.length > 0) upstream.write(head);
			upstream.pipe(clientSocket);
			clientSocket.pipe(upstream);
		});
		upstream.on("error", () => clientSocket.destroy());
		clientSocket.on("error", () => upstream.destroy());
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("No proxy port");

	return {
		url: `http://127.0.0.1:${address.port}`,
		get hits() {
			return hits;
		},
		async close() {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
			});
		},
	};
}

test("createProxyFetch routes discovery through the proxy", async () => {
	const origin = await startFakeOpenAI({ models: ["proxied-model"], modelsPath: "/v1/models" });
	const proxy = await startTestProxy();
	const handle = createProxyFetch(proxy.url);

	try {
		const result = await discoverModels({
			entryPoint: origin.url,
			apiKey: "test",
			fetchImpl: handle.fetch,
		});
		assert.deepEqual(result.modelIds, ["proxied-model"]);
		assert.equal(result.baseUrl, `${origin.url}/v1`);
		assert.ok(proxy.hits > 0);
	} finally {
		await handle.close();
		await proxy.close();
		await origin.close();
	}
});
