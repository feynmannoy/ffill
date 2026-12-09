/**
 * Ctrl+O 打开的子代理面板：左侧列表，右侧卡片。
 *
 * 布局是纯函数（renderPanel），组件只负责选中项、滚动窗口和重绘；
 * 右栏内容直接复用 ../render.ts 里主会话原本用的那张卡片，不再另画一套。
 */

import type { Component } from "@earendil-works/pi-tui";
import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { renderResult } from "../render.ts";
import { type RunView, type SubagentRuns, formatDuration, spinnerFrame, statusGlyph } from "./live.ts";

export interface PanelTheme {
	fg(color: "accent" | "success" | "error" | "warning" | "muted" | "dim" | "text", text: string): string;
	bold(text: string): string;
}

export interface PanelInput {
	width: number;
	/** 正文区可用行数（不含上下边框）。 */
	bodyRows: number;
	runs: readonly RunView[];
	selected: number;
	expanded: boolean;
	spinner: string;
	theme: PanelTheme;
	/** 右栏内容；由调用方用 renderResult 生成，便于单独测试布局。 */
	detail: (run: RunView, width: number) => readonly string[];
}

const ELLIPSIS = "…";
const MIN_INNER = 24;

function fit(text: string, width: number): string {
	if (width <= 0) return "";
	const clipped = truncateToWidth(text, width, ELLIPSIS);
	const pad = width - visibleWidth(clipped);
	return pad > 0 ? clipped + " ".repeat(pad) : clipped;
}

function rule(width: number): string {
	return "─".repeat(Math.max(0, width));
}

function glyphColor(status: RunView["status"]): "success" | "error" | "warning" {
	if (status === "failed") return "error";
	if (status === "running") return "warning";
	return "success";
}

/** 左栏一行：`▸ 1 explore ⠋ 12s`。 */
function listLine(run: RunView, selected: boolean, spinner: string, theme: PanelTheme, width: number): string {
	const marker = selected ? "▸" : " ";
	const glyph = theme.fg(glyphColor(run.status), statusGlyph(run.status, spinner));
	const elapsed = formatDuration(run.startedAt, run.endedAt ?? Date.now());
	const label = `${marker} ${run.number} ${run.agent}`;
	// 时间放最右：先裁剪名字，别把耗时挤没。
	const tail = ` ${glyph} ${elapsed}`;
	const room = width - visibleWidth(tail);
	const head = fit(truncateToWidth(label, Math.max(1, room), ELLIPSIS), Math.max(1, room));
	const text = head + tail;
	return selected ? theme.fg("accent", theme.bold(text)) : text;
}

/** 列表滚动窗口：保证选中项可见，超出时首尾给出省略提示。 */
export function listWindow(total: number, selected: number, rows: number): number[] {
	if (total <= rows) return Array.from({ length: total }, (_, index) => index);
	const start = Math.min(Math.max(0, selected - Math.floor(rows / 2)), Math.max(0, total - rows));
	return Array.from({ length: rows }, (_, index) => start + index);
}

/** 右栏窗口：运行中看尾部（最新动作），结束后看头部。 */
export function detailWindow(lines: readonly string[], rows: number, tail: boolean): string[] {
	if (lines.length <= rows) return [...lines];
	const shown = rows - 1 > 0 ? rows - 1 : rows;
	const hidden = lines.length - shown;
	if (tail) {
		return [`${ELLIPSIS} ${hidden} earlier lines collapsed`, ...lines.slice(lines.length - shown)];
	}
	return [...lines.slice(0, shown), `${ELLIPSIS} ${hidden} more lines`];
}

export function renderPanel(input: PanelInput): string[] {
	const { width, bodyRows, runs, selected, expanded, spinner, theme, detail } = input;
	if (width < MIN_INNER) return [truncateToWidth("subagents (window too narrow)", Math.max(1, width), ELLIPSIS)];

	const leftWidth = Math.min(32, Math.max(14, Math.floor((width - 3) * 0.3)));
	const rightWidth = width - 3 - leftWidth;
	const running = runs.filter((run) => run.status === "running").length;

	// 标题不再挂转圈：列表里每一条已经有自己的状态符号，两处同时转很吵。
	const headLabel = `${theme.bold("subagents")} · ${runs.length - running}/${runs.length} done`;
	const headWidth = visibleWidth(`subagents · ${runs.length - running}/${runs.length} done`);
	const headPad = Math.max(2, width - 3 - headWidth);
	const lines: string[] = [];
	lines.push(theme.fg("dim", "╭─ ") + headLabel + theme.fg("dim", ` ${rule(headPad - 2)}╮`));

	const current = runs[Math.min(Math.max(selected, 0), runs.length - 1)];
	// 右栏文字列宽 = 右栏总宽 - 两侧各一列留白；卡片就按这个宽度渲染，避免多出一列被裁。
	const rightTextWidth = Math.max(1, rightWidth - 2);
	const full = current ? detail(current, rightTextWidth) : [];
	// 高度固定：始终占满 bodyRows，不随内容多少伸缩。
	const rows = Math.max(1, bodyRows);
	const visible = listWindow(runs.length, selected, rows);
	const right = detailWindow(full, rows, current?.status === "running");

	for (let row = 0; row < rows; row++) {
		const index = visible[row];
		const run = index === undefined ? undefined : runs[index];
		const left = run ? listLine(run, index === selected, spinner, theme, leftWidth - 2) : " ".repeat(leftWidth - 2);
		const rightText = right[row] ?? "";
		lines.push(
			theme.fg("dim", "│ ") + left + theme.fg("dim", " │ ") +
				fit(rightText, rightTextWidth) + theme.fg("dim", " │"),
		);
	}

	const hint = expanded ? "↑↓ select · enter collapse · esc close" : "↑↓ select · enter expand · esc close";
	const footPad = Math.max(2, width - 3 - visibleWidth(hint));
	lines.push(theme.fg("dim", `╰─ ${hint} ${rule(footPad - 2)}╯`));
	return lines;
}

interface PanelOptions {
	tui: { terminal?: { rows?: number }; requestRender(): void };
	theme: Theme;
	keybindings: { matches(data: string, id: string): boolean };
	done: (value?: void) => void;
	runs: SubagentRuns;
	/** 打开面板的那个键；再按一次关闭（和 Esc 同效）。 */
	closeKey?: string;
}

export class SubagentPanel implements Component {
	#selected = 0;
	#expanded = false;
	#tick = 0;
	#timer: NodeJS.Timeout | undefined;
	#unsubscribe: () => void;
	#disposed = false;
	private readonly options: PanelOptions;

	constructor(options: PanelOptions) {
		this.options = options;
		this.#unsubscribe = options.runs.subscribe(() => {
			const total = options.runs.list().length;
			if (this.#selected >= total) this.#selected = Math.max(0, total - 1);
			this.#refresh();
		});
		this.#syncTimer();
	}

	/** 同一个键开关：面板打开后 Alt+S 走这里，而不是编辑器上的扩展快捷键。 */
	#matchesCloseKey(data: string): boolean {
		const key = this.options.closeKey;
		if (!key) return false;
		try {
			return matchesKey(data, key as Parameters<typeof matchesKey>[1]);
		} catch {
			return false;
		}
	}

	#spinner(): string {
		return spinnerFrame(this.#tick);
	}

	#hasRunning(): boolean {
		return this.options.runs.running() > 0;
	}

	#syncTimer(): void {
		if (this.#disposed) return;
		if (this.#hasRunning() && !this.#timer) {
			this.#timer = setInterval(() => {
				this.#tick++;
				this.options.tui.requestRender();
			}, 120);
			this.#timer.unref?.();
		} else if (!this.#hasRunning() && this.#timer) {
			clearInterval(this.#timer);
			this.#timer = undefined;
		}
	}

	#refresh(): void {
		this.#syncTimer();
		this.options.tui.requestRender();
	}

	#bodyRows(): number {
		const rows = this.options.tui.terminal?.rows ?? 24;
		// 固定占屏幕高度的 80%：上下边框各一行，所以正文取 80% - 2。
		return Math.max(6, Math.floor(rows * 0.8) - 2);
	}

	render(width: number): readonly string[] {
		const runs = this.options.runs.list();
		const leftWidth = Math.min(32, Math.max(14, Math.floor((width - 3) * 0.3)));
		const rightWidth = Math.max(8, width - 3 - leftWidth);
		const rightTextWidth = Math.max(1, rightWidth - 2);
		return renderPanel({
			width,
			bodyRows: this.#bodyRows(),
			runs,
			selected: this.#selected,
			expanded: this.#expanded,
			spinner: this.#spinner(),
			theme: this.options.theme,
			detail: (run, paneWidth) => {
				try {
					const component = renderResult(
						{
							content: [{ type: "text", text: "" }],
							details: { kind: "pi-subagent", projectAgentsDir: null, results: [run.result] },
						},
						this.#expanded,
						this.options.theme,
					);
					return component.render(paneWidth);
				} catch {
					return [truncateToWidth(run.agent, rightTextWidth, ELLIPSIS)];
				}
			},
		});
	}

	invalidate(): void {}

	dispose(): void {
		this.#disposed = true;
		if (this.#timer) clearInterval(this.#timer);
		this.#timer = undefined;
		this.#unsubscribe();
	}

	handleInput(data: string): void {
		const kb = this.options.keybindings;
		const total = this.options.runs.list().length;
		const isUp = data === "k" || data === "K" || kb.matches(data, "tui.select.up");
		const isDown = data === "j" || data === "J" || kb.matches(data, "tui.select.down");
		const isConfirm = data === "\r" || data === "\n" || kb.matches(data, "tui.select.confirm");
		const isCancel = data === "q" || data === "Q" || data === "\u001b" || kb.matches(data, "tui.select.cancel");

		if (isCancel || this.#matchesCloseKey(data)) {
			this.options.done();
			return;
		}
		if (isUp) {
			this.#selected = total === 0 ? 0 : (this.#selected - 1 + total) % total;
			this.#refresh();
			return;
		}
		if (isDown) {
			this.#selected = total === 0 ? 0 : (this.#selected + 1) % total;
			this.#refresh();
			return;
		}
		if (isConfirm || data === " ") {
			this.#expanded = !this.#expanded;
			this.#refresh();
		}
	}
}

export async function openSubagentPanel(
	ctx: ExtensionContext,
	runs: SubagentRuns,
	closeKey?: string,
): Promise<void> {
	if (ctx.mode !== "tui") {
		const lines = runs.list().map((run) => `${run.number}. ${run.agent} [${run.status}]`);
		ctx.ui.notify(lines.length > 0 ? lines.join("\n") : "No subagent runs in this session yet.", "info");
		return;
	}
	if (runs.list().length === 0) {
		ctx.ui.notify("No subagent runs in this session yet.", "info");
		return;
	}
	await ctx.ui.custom<void>(
		(tui, theme, keybindings, done) => new SubagentPanel({ tui, theme, keybindings, done, runs, closeKey }),
		{ overlay: true, overlayOptions: { anchor: "center", width: "92%", maxHeight: "80%", margin: 1 } },
	);
}
