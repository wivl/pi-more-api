import {
	CURSOR_MARKER,
	Key,
	decodePrintableKey,
	matchesKey,
	renderFakeCursor,
	truncateToWidth,
	visibleWidth,
	type Component,
	type Focusable,
} from "@earendil-works/pi-tui";

export interface SecretInputOptions {
	prompt?: string;
	placeholder?: string;
	placeholderStyle?: (text: string) => string;
}

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * Single-line input that masks its value with bullets.
 * Ctrl+R toggles between masked and plain text.
 */
export class SecretInput implements Component, Focusable {
	private chars: string[] = [];
	private cursor = 0;
	private reveal = false;
	private isInPaste = false;
	private pasteBuffer = "";
	private readonly prompt: string;
	private readonly placeholder: string;
	private readonly placeholderStyle: (text: string) => string;

	onSubmit?: (value: string) => void;
	onEscape?: () => void;
	onChange?: () => void;
	focused = false;

	constructor(options: SecretInputOptions = {}) {
		this.prompt = options.prompt ?? "";
		this.placeholder = options.placeholder ?? "";
		this.placeholderStyle = options.placeholderStyle ?? ((text) => text);
	}

	getValue(): string {
		return this.chars.join("");
	}

	setValue(value: string): void {
		this.chars = Array.from(value);
		this.cursor = this.chars.length;
	}

	handleInput(data: string): void {
		if (data.includes(PASTE_START)) {
			this.isInPaste = true;
			this.pasteBuffer = "";
			data = data.replace(PASTE_START, "");
		}
		if (this.isInPaste) {
			this.pasteBuffer += data;
			const endIndex = this.pasteBuffer.indexOf(PASTE_END);
			if (endIndex !== -1) {
				const pasted = this.pasteBuffer.slice(0, endIndex).replace(/[\r\n\t]/g, "");
				this.insert(pasted);
				this.isInPaste = false;
				const remaining = this.pasteBuffer.slice(endIndex + PASTE_END.length);
				this.pasteBuffer = "";
				if (remaining) this.handleInput(remaining);
			}
			return;
		}

		if (matchesKey(data, Key.enter) || matchesKey(data, Key.return)) {
			this.onSubmit?.(this.getValue());
			return;
		}
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.esc)) {
			this.onEscape?.();
			return;
		}
		if (matchesKey(data, Key.backspace)) {
			if (this.cursor > 0) {
				this.chars.splice(this.cursor - 1, 1);
				this.cursor -= 1;
				this.changed();
			}
			return;
		}
		if (matchesKey(data, Key.delete)) {
			if (this.cursor < this.chars.length) {
				this.chars.splice(this.cursor, 1);
				this.changed();
			}
			return;
		}
		if (matchesKey(data, Key.left)) {
			this.cursor = Math.max(0, this.cursor - 1);
			return;
		}
		if (matchesKey(data, Key.right)) {
			this.cursor = Math.min(this.chars.length, this.cursor + 1);
			return;
		}
		if (matchesKey(data, Key.home) || matchesKey(data, Key.ctrl("a"))) {
			this.cursor = 0;
			return;
		}
		if (matchesKey(data, Key.end) || matchesKey(data, Key.ctrl("e"))) {
			this.cursor = this.chars.length;
			return;
		}
		if (matchesKey(data, Key.ctrl("u"))) {
			this.chars = [];
			this.cursor = 0;
			this.changed();
			return;
		}
		if (matchesKey(data, Key.ctrl("w"))) {
			this.deleteWordBackwards();
			return;
		}
		if (matchesKey(data, Key.ctrl("r"))) {
			this.reveal = !this.reveal;
			this.changed();
			return;
		}

		const printable = decodePrintableKey(data);
		if (printable !== undefined) {
			this.insert(printable);
			return;
		}

		// IME commits and multi-character input that is not an escape sequence.
		if (data.length > 0 && !data.startsWith("\x1b")) {
			const text = Array.from(data)
				.filter((char) => char >= " " && char !== "\x7f")
				.join("");
			if (text) this.insert(text);
		}
	}

	private insert(text: string): void {
		const inserted = Array.from(text);
		if (inserted.length === 0) return;
		this.chars.splice(this.cursor, 0, ...inserted);
		this.cursor += inserted.length;
		this.changed();
	}

	private deleteWordBackwards(): void {
		if (this.cursor === 0) return;
		let index = this.cursor;
		while (index > 0 && this.chars[index - 1] === " ") index -= 1;
		while (index > 0 && this.chars[index - 1] !== " ") index -= 1;
		this.chars.splice(index, this.cursor - index);
		this.cursor = index;
		this.changed();
	}

	private changed(): void {
		this.onChange?.();
	}

	invalidate(): void {}

	render(width: number): string[] {
		const promptWidth = visibleWidth(this.prompt);
		const available = Math.max(1, width - promptWidth);

		if (this.chars.length === 0 && this.placeholder) {
			const placeholder = truncateToWidth(this.placeholder, available, "");
			const graphemes = Array.from(placeholder);
			const atCursor = graphemes[0] ?? " ";
			const afterCursor = graphemes.slice(1).join("");
			const marker = this.focused ? CURSOR_MARKER : "";
			const text = `${marker}${renderFakeCursor(this.placeholderStyle(atCursor))}${this.placeholderStyle(afterCursor)}`;
			const padding = " ".repeat(Math.max(0, available - visibleWidth(text)));
			return [this.prompt + text + padding];
		}

		const display = this.reveal ? [...this.chars] : this.chars.map(() => "•");
		const total = display.length;

		let windowStart = 0;
		if (total >= available) {
			const scrollWidth = this.cursor === total ? Math.max(1, available - 1) : available;
			windowStart = Math.max(0, Math.min(this.cursor - Math.floor(scrollWidth / 2), total - scrollWidth));
		}
		const windowChars = display.slice(windowStart, windowStart + available);
		const localCursor = Math.max(0, Math.min(this.cursor - windowStart, windowChars.length));
		const before = windowChars.slice(0, localCursor).join("");
		const atCursor = windowChars[localCursor] ?? " ";
		const after = windowChars.slice(localCursor + 1).join("");

		const marker = this.focused ? CURSOR_MARKER : "";
		const text = `${before}${marker}${renderFakeCursor(atCursor)}${after}`;
		const padding = " ".repeat(Math.max(0, available - visibleWidth(text)));
		return [this.prompt + text + padding];
	}
}
