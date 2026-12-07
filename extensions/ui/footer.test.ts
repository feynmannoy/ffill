import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionContext, ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createCacheReader, registerFooter, renderExtensionStatuses, renderStatusLine } from "./footer.ts";

const theme: Pick<Theme, "fg" | "style" | "appearance"> = {
	appearance: "dark",
	fg: (_color, text) => `\x1b[37m${text}\x1b[39m`,
	style: (text) => `\x1b[36m${text}\x1b[39m`,
};
const state = {
	cwd: "/workspace/qa/项目/实验台👩‍💻",
	git: { branch: "feature/中文", staged: 2, modified: 3, untracked: 4, conflicts: 1, ahead: 5, behind: 6 },
	model: "gpt-long-model-name",
	context: { tokens: 61_700, contextWindow: 500_000, percent: 12.34 },
};

function render(width: number, plain = false): string {
	const [line] = renderStatusLine(width, theme, state, plain, "/workspace/qa");
	assert.ok(visibleWidth(line) <= width, `status line exceeds ${width} columns`);
	return stripVTControlCharacters(line);
}

test("宽屏显示四个段和非零 Git 计数；普通分隔符不依赖 Powerline 字形", () => {
	assert.match(render(120), /^~\/项目\/实验台👩‍💻  ⎇ feature\/中文 !1 \+2 ~3 \?4 ↑5 ↓6 +gpt-long-model-name  ctx 61\.7k\/500k \(12\.3%\)$/u);
	assert.match(render(120, true), / \| git:feature/);
	assert.doesNotMatch(render(120, true), /[⎇]/);
});

test("窄屏先隐藏 Git 详情，再隐藏分支并保留占用", () => {
	const full = render(120).replace(/ {2,}/, "  ");
	assert.equal(render(visibleWidth(full)), full);
	const branchOnly = full.replace(" !1 +2 ~3 ?4 ↑5 ↓6", "");
	assert.equal(render(visibleWidth(branchOnly)), branchOnly);
	assert.doesNotMatch(render(visibleWidth(branchOnly) - 1), /⎇/);
	assert.match(render(46), /^实验台👩‍💻 .*gpt-long-model-name/u);
	assert.match(render(24), /12\.3%$/);
	for (let width = 1; width <= 100; width++) {
		render(width);
		render(width, true);
	}
	assert.deepEqual(renderStatusLine(0, theme, state), []);
});

test("上下文仅百分比变色：严格阈值，红色优先；模型名单独上色", () => {
	const colors = new Map<string, unknown>();
	const recordTheme: typeof theme = {
		...theme,
		fg: (color, text) => { colors.set(text, color); return text; },
		style: (text, { fg }) => { colors.set(text, fg); return text; },
	};
	for (const [tokens, contextWindow, percent, counts, color] of [
		[150_000, 500_000, 30, "150k/500k", "muted"],
		[180_000, 500_000, 36, "180k/500k", "warning"],
		[120_000, 150_000, 80, "120k/150k", "muted"],
		[128_000, 150_000, 85.3, "128k/150k", "error"],
		[420_000, 500_000, 84, "420k/500k", "error"],
	] as const) {
		colors.clear();
		renderStatusLine(120, recordTheme, { ...state, context: { tokens, contextWindow, percent } }, false, "/workspace/qa");
		assert.equal(colors.get(counts), "text");
		assert.equal(colors.get(` (${percent.toFixed(1)}%)`), color);
	}
	assert.deepEqual(colors.get("~/项目/实验台👩‍💻"), { kind: "rgb", r: 209, g: 182, b: 149 });
	assert.deepEqual(colors.get(state.model), { kind: "rgb", r: 141, g: 187, b: 235 });
	assert.equal(colors.get("⎇ feature/中文"), "error");
	assert.equal(colors.get("!1"), "error");
	assert.equal(colors.get("+2"), "success");
	assert.equal(colors.get("~3"), "error");
	assert.deepEqual(colors.get("?4"), { kind: "rgb", r: 199, g: 158, b: 105 });
	assert.deepEqual(colors.get("↑5"), { kind: "rgb", r: 178, g: 190, b: 200 });
	assert.equal(colors.get("↓6"), "warning");
	const cleanGit = { ...state.git, staged: 0, modified: 0, untracked: 0, conflicts: 0 };
	renderStatusLine(120, { ...recordTheme, appearance: "light" }, { ...state, git: cleanGit }, false, "/workspace/qa");
	assert.equal(colors.get("⎇ feature/中文"), "success", "上游差异不会使工作区变脏");
	renderStatusLine(120, { ...recordTheme, appearance: "light" }, { ...state, git: { ...cleanGit, modified: 3, untracked: 2 } }, false, "/workspace/qa");
	assert.equal(colors.get("⎇ feature/中文"), "warning");
	assert.equal(colors.get("~3"), "warning");
	assert.deepEqual(colors.get("?2"), { kind: "rgb", r: 135, g: 90, b: 40 });
	assert.deepEqual(colors.get("↑5"), { kind: "rgb", r: 98, g: 111, b: 123 });
	assert.deepEqual(colors.get("~/项目/实验台👩‍💻"), { kind: "rgb", r: 118, g: 88, b: 56 });
	assert.deepEqual(colors.get(state.model), { kind: "rgb", r: 36, g: 89, b: 143 });
});

test("无仓库或占用未知时不伪造数据，底部扩展状态单独清理并截断", () => {
	const [main] = renderStatusLine(36, theme, { cwd: "/tmp/工作区\n\x1b[2J" }, true);
	assert.match(stripVTControlCharacters(main), /no model \| ctx —$/);
	assert.doesNotMatch(main, /git:|\n|\x1b\[2J/);
	const [status] = renderExtensionStatuses(36, theme, ["working\n\tnow", "\x1b[2J", "中文状态"]);
	assert.equal(stripVTControlCharacters(status), "working now · 中文状态");
	const [narrowStatus] = renderExtensionStatuses(6, theme, ["中文状态很长"]);
	assert.ok(narrowStatus && visibleWidth(narrowStatus) <= 6);
	assert.deepEqual(renderExtensionStatuses(36, theme, []), []);
});

test("推理档位、上下文数字和缓存信息在宽屏出现，窄屏保留百分比", () => {
	const metrics = {
		...state, cwd: "/tmp/demo", git: undefined, model: "gpt-6.2-sol", thinkingLevel: "medium" as const,
		cacheRead: 24_000,
	};
	const row = (width: number, plain = false) => stripVTControlCharacters(renderStatusLine(width, theme, metrics, plain)[0]);
	assert.match(row(95), /gpt-6\.2-sol \(med\)  ctx 61\.7k\/500k \(12\.3%\) · cache in: 24k$/);
	assert.match(row(95, true), /\(med\) \| ctx .* · cache in: 24k$/);
	assert.doesNotMatch(row(50), /cache/);
	assert.match(row(24), /12\.3%$/);
	for (let width = 1; width < 100; width++) assert.ok(visibleWidth(row(width)) <= width);
	const unknown = { ...metrics, context: { tokens: null, contextWindow: 500_000, percent: null }, cacheRead: undefined };
	assert.match(stripVTControlCharacters(renderStatusLine(95, theme, unknown)[0]), /ctx —\/500k$/);
	assert.match(stripVTControlCharacters(renderStatusLine(95, theme, { ...metrics, cacheRead: 0 })[0]), /cache in: 0$/);
	assert.match(stripVTControlCharacters(renderStatusLine(95, theme, { ...metrics, cacheRead: 3_600_000 })[0]), /cache in: 3\.6M$/);
});

test("缓存读取跳过失败响应，且随会话分支切换", () => {
	let leaf: string | null = null;
	const assistant = (parentId: string | null, cacheRead: number, stopReason: string) => ({
		type: "message", parentId, message: { role: "assistant", stopReason, usage: { cacheRead, cacheWrite: 0 } },
	});
	const entries = new Map([
		["ok", assistant(null, 24000, "stop")], ["failed", assistant("ok", 999, "error")],
		["abort", assistant("failed", 888, "aborted")], ["other", assistant(null, 1000, "toolUse")],
	]);
	const read = createCacheReader({
		getLeafId: () => leaf, getLeafEntry: () => leaf ? entries.get(leaf) : undefined,
		getEntry: (id: string) => entries.get(id),
	} as never);
	assert.equal(read(), undefined);
	leaf = "abort";
	assert.equal(read(), 24000);
	assert.equal(read(), 24000);
	leaf = "other";
	assert.equal(read(), 1000);
	leaf = null;
	assert.equal(read(), undefined);
});

test("ui 只在 TUI 安装输入框上方状态行，底部只留 setStatus 文本", () => {
	type FooterFactory = NonNullable<Parameters<ExtensionUIContext["setFooter"]>[0]>;
	type WidgetFactory = NonNullable<Parameters<ExtensionUIContext["setWidget"]>[1]>;
	let start!: (event: unknown, ctx: ExtensionContext) => void;
	let shutdown!: () => void;
	let widget: WidgetFactory | undefined;
	let footer: FooterFactory | undefined;
	registerFooter({
		on(event: string, handler: typeof start) {
			if (event === "session_start") start = handler;
			else if (event === "session_shutdown") shutdown = () => handler(undefined, {} as ExtensionContext);
		},
	} as never);
	let model = "first";
	let percent = 0;
	const ctx = {
		mode: "rpc", cwd: "/tmp",
		get model() { return { id: model }; },
		thinkingLevel: "medium",
		getContextUsage() { return { tokens: percent * 5000, contextWindow: 500000, percent }; },
		sessionManager: { getLeafId: () => null },
		ui: {
			setWidget(key: string, value: WidgetFactory, opts: { placement: string }) {
				assert.equal(key, "ui.status-line");
				assert.equal(opts.placement, "aboveEditor");
				widget = value;
			},
			setFooter(value: FooterFactory) { footer = value; },
		},
	};
	start({}, ctx as unknown as ExtensionContext);
	assert.equal(widget, undefined);
	assert.equal(footer, undefined);
	ctx.mode = "tui";
	start({}, ctx as unknown as ExtensionContext);
	const createWidget = widget as WidgetFactory | undefined;
	const createFooter = footer as FooterFactory | undefined;
	assert.ok(createWidget && createFooter);
	const component = createWidget({ requestRender() {} } as never, theme as Theme);
	try {
		assert.match(stripVTControlCharacters(component.render(90)[0]), /first \(med\).*0\/500k \(0\.0%\)/);
		model = "second";
		percent = 90;
		assert.match(stripVTControlCharacters(component.render(90)[0]), /second.*90\.0%/);
		const data = { getExtensionStatuses: () => new Map([["test", "status text"]]) };
		const bottom = createFooter({} as never, theme as Theme, data as never);
		assert.deepEqual(bottom.render(90).map(stripVTControlCharacters), ["status text"]);
	} finally {
		shutdown();
		component.dispose?.();
	}
});
