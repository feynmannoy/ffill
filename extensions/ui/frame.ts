/**
 * 圆角步进框的绘制层。
 *
 * 只做一件事：给定状态和终端宽度，返回行数组。不读 pi 状态、不发请求、不碰上下文。
 * 宽度一律走 pi-tui 的 visibleWidth/truncateToWidth —— pi 每行结束会 reset ANSI，
 * 所以每个片段都是独立着色的完整字符串。
 */

import { stripVTControlCharacters } from "node:util";
import {
	type Component,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	rgbColor,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";

export type FrameStatus = "running" | "success" | "error";
const frameColors = {
	dark: {
		border: rgbColor(104, 123, 143), indicator: rgbColor(196, 214, 223),
		lookup: rgbColor(185, 208, 232), change: rgbColor(219, 203, 184), execute: rgbColor(199, 207, 215),
		subagent: rgbColor(122, 170, 146),
	},
	light: {
		border: rgbColor(104, 123, 141), indicator: rgbColor(64, 85, 107),
		lookup: rgbColor(56, 85, 119), change: rgbColor(101, 77, 56), execute: rgbColor(75, 85, 99),
		subagent: rgbColor(74, 118, 97),
	},
} as const;
type FrameColor = keyof typeof frameColors.dark;
type ToolGroup = "lookup" | "change" | "execute";
export type FrameToken = "success" | "error" | "warning" | "dim" | "muted" | FrameColor;
const spinnerFrames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

export interface FrameTheme {
	/** 自定义色调走 style()，不经过这里。 */
	fg(token: Exclude<FrameToken, FrameColor>, text: string): string;
	bold(text: string): string;
	/** 自定义 RGB 需要 style；老主题接口没提供时降级为无色。 */
	style?(text: string, options: { fg: ReturnType<typeof rgbColor> }): string;
	appearance?: "dark" | "light";
}

export interface FrameState {
	/** 标题主体，例如 `bash  npm test`。 */
	title: string;
	status: FrameStatus;
	toolLabel?: { name: string; group: ToolGroup };
	spinnerTick?: number;
	/** 右上角徽标，例如耗时 `0.4s`。 */
	badge?: string;
	/** 折叠时唯一可见的那一行。 */
	brief: string;
	/** 展开时的正文行。 */
	body: string[];
	/** 展开时先显示的完整命令（仅 bash）。 */
	command?: string[];
	/** pi 的全局展开态（Ctrl+O）。 */
	hostExpanded: boolean;
	/** 单击产生的单行覆盖，优先于 hostExpanded。 */
	override?: boolean;
	/** 请求重绘，来自渲染上下文。 */
	invalidate: () => void;
	/** 这一步的工具自带渲染器（通常是另一个扩展的），被我们的框顶掉了。 */
	conflict?: boolean;
	/** 框的色调覆盖；`subagent` 用灰绿色，不再跟工具状态走。 */
	tone?: "subagent";
	/**
	 * 结果槽的组件是否已建出来。pi 在第一次
	 * 增量结果时就会建 tail（用 isPartial 标记），此时 status 仍是 running ——
	 * 所以「有没有 tail」不能靠 status 推断，否则 head 会把命令画两遍。
	 */
	tailReady?: boolean;
	codemode?: { scriptExpanded?: boolean; resultExpanded?: boolean };
}

const ELLIPSIS = "…";
/** 再窄就画不出框了，退回一行纯文本。 */
const MIN_INNER = 14;
const CODEMODE_SCRIPT_PREVIEW_LINES = 6;

export function isExpanded(state: FrameState): boolean {
	return state.override ?? state.hostExpanded;
}

function borderToken(state: FrameState): FrameToken {
	if (state.toolLabel) return "border";
	if (state.tone === "subagent") return "subagent";
	if (state.status === "error") return "error";
	if (state.status === "running") return "warning";
	return "success";
}

function statusDot(state: FrameState): string {
	if (state.toolLabel) {
		if (state.status === "running") return spinnerFrames[(state.spinnerTick ?? 0) % spinnerFrames.length];
		return state.status === "error" ? "×" : "✓";
	}
	if (state.status === "error") return "✖";
	return state.status === "running" ? "◐" : "✔";
}

/** 主题里已经确认不存在的 token（按 theme 对象分开记，换主题会重新试）。 */
const missingTokens = new WeakMap<object, Set<string>>();

/**
 * 给一段文字上色。
 *
 * pi 的 `theme.fg()` 遇到不认识的 token 会 `throw new Error("Unknown theme color")`，
 * 而我们的 `render()` 不在 pi 的错误兜底里——一个改名的主题 token 就能把整屏画砸。
 * 所以这里降级成无色：丢颜色，不丢框；同一主题下每个 token 只试一次。
 */
function paint(theme: FrameTheme, token: FrameToken, text: string): string {
	const missing = missingTokens.get(theme);
	if (missing?.has(token)) return text;
	try {
		const color = frameColors[theme.appearance ?? "dark"][token as FrameColor];
		return color ? (theme.style?.(text, { fg: color }) ?? text) : theme.fg(token as Exclude<FrameToken, FrameColor>, text);
	} catch {
		// 只有"主题没有这个 token"会走到这里；其它异常也一并降级，总比崩屏好。
		if (missing) missing.add(token);
		else missingTokens.set(theme, new Set([token]));
		return text;
	}
}

function paintTitle(state: FrameState, theme: FrameTheme, title: string): string {
	const label = state.toolLabel;
	if (!label) return theme.bold(title);
	return paint(theme, label.group, theme.bold(title.slice(0, label.name.length))) + title.slice(label.name.length);
}

/** 顶边：`╭─ ● 标题 ───── 0.4s ─╮`，总宽精确等于 inner。 */
function topLine(state: FrameState, inner: number, theme: FrameTheme, token: FrameToken): string {
	// ⚠ 紧跟状态点：提醒这一步抢了别人画好的渲染器。
	const dot = statusDot(state);
	const conflict = state.conflict ? "⚠ " : "";
	const prefix = `╭─ ${dot} ${conflict}`;
	const trailing = "─╮";
	// 固定开销：前缀 + 标题后一个空格 + 至少一个 ─ + 结尾
	const overhead = visibleWidth(prefix) + 1 + visibleWidth(trailing);

	// 徽标挤不下就先丢徽标，再不行就继续压缩标题。
	let badge = state.badge ? ` ${state.badge} ` : "";
	if (inner - overhead - visibleWidth(badge) < 2) badge = "";

	const titleRoom = Math.max(1, inner - overhead - visibleWidth(badge) - 1);
	const title = visibleWidth(state.title) > titleRoom
		? truncateToWidth(state.title, titleRoom, ELLIPSIS)
		: state.title;

	const fill = Math.max(
		1,
		inner - visibleWidth(prefix) - visibleWidth(title) - 1 - visibleWidth(badge) - visibleWidth(trailing),
	);

	if (!state.toolLabel) return paint(theme, token, prefix + paintTitle(state, theme, title) + " " + "─".repeat(fill) + badge + trailing);
	return paint(theme, token, "╭─ ") + paint(theme, "indicator", dot) + " " + conflict + paintTitle(state, theme, title)
		+ " " + paint(theme, token, "─".repeat(fill)) + (badge ? paint(theme, "muted", badge) : "") + paint(theme, token, trailing);
}

/** 内容行：`│ 正文 │`，正文补齐到 contentWidth。 */
function bodyLine(text: string, inner: number, theme: FrameTheme, token: FrameToken, contentWidth: number): string {
	return paint(theme, token, "│ ") + truncateToWidth(text, contentWidth, ELLIPSIS, true) + paint(theme, token, " │");
}

function bottomLine(inner: number, theme: FrameTheme, token: FrameToken): string {
	return paint(theme, token, `╰${"─".repeat(Math.max(0, inner - 2))}╯`);
}

/** 命令与输出之间的分隔线。 */
function separatorLine(inner: number, theme: FrameTheme, token: FrameToken): string {
	return paint(theme, token, `├${"─".repeat(Math.max(0, inner - 2))}┤`);
}

/** 太窄时退回一行纯文本，绝不溢出。 */
function fallbackLines(state: FrameState, theme: FrameTheme, width: number): string[] {
	const dot = statusDot(state);
	const title = state.toolLabel ? paint(theme, "indicator", dot) + " " + paintTitle(state, theme, state.title) : `${dot} ${state.title}`;
	return [truncateToWidth(title, width, ELLIPSIS, true)];
}

/**
 * 一步 = 两个组件：
 *   head 画顶边（运行中或折叠时同时画正文与底边，保证任何时候都是闭合的框）
 *   tail 画展开态的正文行与底边
 * 两者共享同一个 state，所以 head 在真正 render 时能看到 tail 刚写入的结果。
 */
export class StepFrame implements Component {
	private readonly state: FrameState;
	private readonly theme: FrameTheme;
	private readonly role: "head" | "tail";
	private readonly pad: number;
	readonly nativeContent?: Component;
	private scriptHintRow?: number;

	constructor(state: FrameState, theme: FrameTheme, role: "head" | "tail", pad: number, nativeContent?: Component) {
		this.state = state;
		this.theme = theme;
		this.role = role;
		this.pad = pad;
		this.nativeContent = nativeContent;
	}

	render(width: number): readonly string[] {
		this.scriptHintRow = undefined;
		const inner = width - this.pad * 2;
		const framed = inner >= MIN_INNER;
		const theme = this.theme;
		if (!framed && !this.nativeContent) return this.role === "head" ? fallbackLines(this.state, theme, width) : [];

		const token = borderToken(this.state);
		const contentWidth = framed ? inner - 4 : Math.max(width, 1);
		const inset = " ".repeat(this.pad);
		const lines: string[] = [];
		// 每行内容恰好 inner 宽，两侧各留 pad，总宽等于终端宽度。
		const push = (line: string) => lines.push(inset + line + inset);
		const pushBody = (text: string, bodyToken = token) => {
			if (framed) push(bodyLine(text, inner, theme, this.state.toolLabel ? token : bodyToken, contentWidth));
			else lines.push(truncateToWidth(text, width, ELLIPSIS));
		};
		const expanded = isExpanded(this.state);
		// 结果还没回来时没有 tail，head 必须自己把框合上。
		const tailPending = this.state.tailReady !== true;

		if (this.nativeContent) {
			// Pi already wraps, highlights and limits its own content for the given width.
			let nativeLines = this.nativeContent.render(contentWidth);
			if (this.role === "head") {
				if (framed) push(topLine(this.state, inner, theme, token));
				else lines.push(...fallbackLines(this.state, theme, width));
				// Keep native diagnostics, but don't repeat the plain native heading.
				if (stripVTControlCharacters(nativeLines[0] ?? "").trim() === this.state.title) {
					nativeLines = nativeLines.slice(1);
				}
			}
			const hidden = nativeLines.length - CODEMODE_SCRIPT_PREVIEW_LINES;
			const hasScriptPreview = this.role === "head" && this.state.codemode && hidden > 0;
			const showScript = this.state.codemode?.scriptExpanded ?? this.state.hostExpanded;
			if (hasScriptPreview && !showScript) nativeLines = nativeLines.slice(0, CODEMODE_SCRIPT_PREVIEW_LINES);
			for (const line of nativeLines) pushBody(line);
			if (hasScriptPreview) {
				this.scriptHintRow = lines.length;
				pushBody(paint(theme, "muted", showScript ? "… Click to collapse script" : `… +${hidden} lines · click to expand script`));
			}
			if (framed && (this.role === "tail" || tailPending)) push(bottomLine(inner, theme, token));
			return lines;
		}

		if (this.role === "head") {
			push(topLine(this.state, inner, theme, token));
			if (!expanded) {
				pushBody(this.state.brief || "…");
				push(bottomLine(inner, theme, token));
				return lines;
			}
			// 展开了但结果还没回来（没有 tail）：自己把命令和状态画完并合上。
			if (tailPending) {
				const command = this.state.command ?? [];
				command.forEach((line, index) => {
					pushBody(index === 0 ? `❯ ${line}` : `  ${line}`, "muted");
				});
				pushBody(this.state.brief || "…");
				push(bottomLine(inner, theme, token));
			}
			return lines;
		}

		if (!expanded) return [];
		// 展开的第一段永远是"这条命令到底是什么"，否则长命令永远看不见全貌。
		const command = this.state.command ?? [];
		if (command.length > 0) {
			command.forEach((line, index) => {
				const text = index === 0 ? `❯ ${line}` : `  ${line}`;
				pushBody(text, "muted");
			});
			push(separatorLine(inner, theme, token));
		}
		// 全是空串的结果等于没有输出，否则框里会白占一行空白。
		const body = this.state.body.some((line) => line.trim()) ? this.state.body : [];
		// 框头的 ⚠ 只是一个符号，展开后给一句人话解释它是什么。
		if (this.state.conflict) {
			pushBody("⚠ 这个工具自带渲染器（可能是别的扩展），已被 step-frames 覆盖", "warning");
		}
		if (body.length === 0) {
			// 还在跑就说还在跑，跑完了没输出才说没有输出。
			const running = this.state.status === "running";
			pushBody(running ? this.state.brief || "…" : "(no output)", running ? token : "dim");
		} else {
			for (const line of body) {
				pushBody(line, "dim");
			}
		}
		push(bottomLine(inner, theme, token));
		return lines;
	}

	/** 单击整行折叠/展开；键盘用户走 pi 自带的 Ctrl+O。 */
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left") return undefined;
		const codemode = this.state.codemode;
		if (codemode) {
			if (event.y === this.scriptHintRow) {
				codemode.scriptExpanded = !(codemode.scriptExpanded ?? this.state.hostExpanded);
			} else if (this.state.tailReady) {
				codemode.resultExpanded = !(codemode.resultExpanded ?? this.state.hostExpanded);
			} else {
				return undefined;
			}
			this.state.invalidate();
			return { handled: true, render: true };
		}
		this.state.override = !isExpanded(this.state);
		this.state.invalidate();
		return { handled: true, render: true };
	}

	invalidate(): void {
		this.nativeContent?.invalidate();
	}
}
