import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { SecretInput } from "../src/ui/secret-input.ts";

function firstLine(input: SecretInput, width = 24): string {
	return stripTerminalSequences(input.render(width)[0] ?? "");
}

test("SecretInput masks its value by default", () => {
	const input = new SecretInput({ prompt: "> " });
	input.setValue("sk-secret");
	assert.match(firstLine(input), /•/);
	assert.doesNotMatch(firstLine(input), /sk-secret/);
});

test("SecretInput reveals its value with Ctrl+R", () => {
	const input = new SecretInput({ prompt: "> " });
	input.setValue("sk-secret");
	input.handleInput("\x12");
	assert.match(firstLine(input, 40), /sk-secret/);
});

test("SecretInput accepts bracketed paste and submits", () => {
	const input = new SecretInput({ prompt: "> " });
	let submitted: string | undefined;
	input.onSubmit = (value) => {
		submitted = value;
	};

	input.handleInput("\x1b[200~pasted-key\x1b[201~");
	assert.equal(input.getValue(), "pasted-key");

	input.handleInput("\r");
	assert.equal(submitted, "pasted-key");
});

test("SecretInput edits with backspace and Ctrl+U", () => {
	const input = new SecretInput({ prompt: "> " });
	input.handleInput("abc");
	input.handleInput("\x7f");
	assert.equal(input.getValue(), "ab");
	input.handleInput("\x15");
	assert.equal(input.getValue(), "");
});
