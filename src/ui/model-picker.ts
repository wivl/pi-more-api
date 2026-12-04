import {
	Key,
	decodePrintableKey,
	matchesKey,
	truncateToWidth,
	type Component,
} from "@earendil-works/pi-tui";

export interface PickerTheme {
	accent(text: string): string;
	text(text: string): string;
	muted(text: string): string;
	dim(text: string): string;
	success(text: string): string;
	warning(text: string): string;
	error(text: string): string;
	bold(text: string): string;
}

export interface ModelPickerOptions {
	items: string[];
	selected?: Iterable<string>;
	maxVisible?: number;
	theme: PickerTheme;
}

/** Searchable, filterable multi-select list for model ids. */
export class ModelPicker implements Component {
	private readonly items: string[];
	private readonly selected = new Set<string>();
	private readonly maxVisible: number;
	private readonly theme: PickerTheme;
	private filter = "";
	private index = 0;
	private error: string | undefined;

	onSubmit?: (selectedIds: string[]) => void;
	onCancel?: () => void;

	constructor(options: ModelPickerOptions) {
		this.items = [...new Set(options.items)];
		for (const id of options.selected ?? this.items) {
			if (this.items.includes(id)) this.selected.add(id);
		}
		this.maxVisible = options.maxVisible ?? 12;
		this.theme = options.theme;
	}

	private filteredItems(): string[] {
		if (!this.filter) return this.items;
		const needle = this.filter.toLowerCase();
		return this.items.filter((item) => item.toLowerCase().includes(needle));
	}

	private clampIndex(): void {
		const total = this.filteredItems().length;
		this.index = total === 0 ? 0 : Math.max(0, Math.min(this.index, total - 1));
	}

	handleInput(data: string): void {
		const filtered = this.filteredItems();

		if (matchesKey(data, Key.up)) {
			this.index = Math.max(0, this.index - 1);
			this.error = undefined;
			return;
		}
		if (matchesKey(data, Key.down)) {
			this.index = Math.max(0, Math.min(this.index + 1, filtered.length - 1));
			this.error = undefined;
			return;
		}
		if (matchesKey(data, Key.pageUp)) {
			this.index = Math.max(0, this.index - this.maxVisible);
			return;
		}
		if (matchesKey(data, Key.pageDown)) {
			this.index = Math.max(0, Math.min(this.index + this.maxVisible, filtered.length - 1));
			return;
		}
		if (matchesKey(data, Key.home)) {
			this.index = 0;
			return;
		}
		if (matchesKey(data, Key.end)) {
			this.index = Math.max(0, filtered.length - 1);
			return;
		}
		if (matchesKey(data, Key.space)) {
			const item = filtered[this.index];
			if (!item) return;
			if (this.selected.has(item)) this.selected.delete(item);
			else this.selected.add(item);
			this.error = undefined;
			return;
		}
		if (matchesKey(data, Key.tab)) {
			const allSelected = filtered.length > 0 && filtered.every((item) => this.selected.has(item));
			for (const item of filtered) {
				if (allSelected) this.selected.delete(item);
				else this.selected.add(item);
			}
			return;
		}
		if (matchesKey(data, Key.enter) || matchesKey(data, Key.return)) {
			if (this.selected.size === 0) {
				this.error = "Select at least one model.";
				return;
			}
			this.onSubmit?.(this.items.filter((item) => this.selected.has(item)));
			return;
		}
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.esc)) {
			if (this.filter) {
				this.filter = "";
				this.index = 0;
				this.clampIndex();
				return;
			}
			this.onCancel?.();
			return;
		}
		if (matchesKey(data, Key.backspace)) {
			const chars = Array.from(this.filter);
			if (chars.length > 0) {
				chars.pop();
				this.filter = chars.join("");
				this.index = 0;
				this.clampIndex();
			}
			return;
		}

		const printable = decodePrintableKey(data);
		const text = printable ?? (data.length > 0 && !data.startsWith("\x1b") ? data : undefined);
		if (text && text !== " ") {
			this.filter += text;
			this.index = 0;
			this.clampIndex();
			this.error = undefined;
		}
	}

	private selectedCountLabel(): string {
		return `${this.selected.size}/${this.items.length} selected`;
	}

	render(width: number): string[] {
		const lines: string[] = [];
		const filtered = this.filteredItems();

		lines.push(
			this.theme.bold(
				truncateToWidth(`Models — ${this.selectedCountLabel()}`, width),
			),
		);
		lines.push(
			this.filter
				? this.theme.text(truncateToWidth(`Search: ${this.filter}`, width))
				: this.theme.dim(truncateToWidth("Type to search", width)),
		);

		if (filtered.length === 0) {
			lines.push(this.theme.warning(truncateToWidth("No models match the search.", width)));
		} else {
			const start = Math.max(
				0,
				Math.min(
					this.index - Math.floor(this.maxVisible / 2),
					Math.max(0, filtered.length - this.maxVisible),
				),
			);
			const end = Math.min(filtered.length, start + this.maxVisible);

			for (let row = start; row < end; row += 1) {
				const item = filtered[row];
				if (item === undefined) continue;
				const isSelected = this.selected.has(item);
				const isCurrent = row === this.index;
				const checkbox = isSelected ? "[x]" : "[ ]";
				const prefix = isCurrent ? "> " : "  ";
				const line = `${prefix}${checkbox} ${item}`;
				const styled = isCurrent
					? this.theme.accent(line)
					: isSelected
						? this.theme.text(line)
						: this.theme.dim(line);
				lines.push(truncateToWidth(styled, width, ""));
			}

			if (filtered.length > this.maxVisible) {
				lines.push(
					this.theme.dim(
						truncateToWidth(`${start + 1}-${end} of ${filtered.length}`, width),
					),
				);
			}
		}

		if (this.error) {
			lines.push(this.theme.error(truncateToWidth(this.error, width)));
		}
		lines.push(
			this.theme.dim(
				truncateToWidth(
					"space toggle · tab all/none · ↑/↓ move · enter confirm · esc back",
					width,
					"",
				),
			),
		);

		return lines;
	}

	invalidate(): void {}
}
