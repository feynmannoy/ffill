import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { type RunView, SubagentRuns } from "./live.ts";
import { SubagentPanel, detailWindow, listWindow, renderPanel } from "./panel.ts";

const theme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
};

function run(overrides: Partial<RunView> = {}): RunView {
	return {
		key: "1:0",
		number: 1,
		agent: "explore",
		prompt: "看看目录",
		status: "completed",
		items: [],
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
		startedAt: Date.now() - 3000,
		endedAt: Date.now(),
		result: {
			callIndex: 0, agent: "explore", agentSource: "user", prompt: "看看目录",
			initialContext: "empty", exitCode: 0, messages: [], stderr: "",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
		} as never,
		...overrides,
	};
}

test("列表窗口保证选中项可见，并夹住边界", () => {
	assert.deepEqual(listWindow(3, 0, 5), [0, 1, 2]);
	assert.deepEqual(listWindow(10, 0, 4), [0, 1, 2, 3]);
	assert.deepEqual(listWindow(10, 9, 4), [6, 7, 8, 9]);
	assert.equal(listWindow(10, 5, 4).length, 4);
	assert.ok(listWindow(10, 5, 4).includes(5));
	assert.deepEqual(listWindow(0, 0, 4), []);
});

test("右栏窗口：运行中看尾部，结束后看头部", () => {
	const lines = Array.from({ length: 10 }, (_, index) => `line${index}`);
	assert.deepEqual(detailWindow(lines.slice(0, 3), 5, false), lines.slice(0, 3));
	const tail = detailWindow(lines, 4, true);
	assert.equal(tail.length, 4);
	assert.match(tail[0], /7 earlier lines collapsed/);
	assert.equal(tail[3], "line9");
	const head = detailWindow(lines, 4, false);
	assert.equal(head.length, 4);
	assert.match(head[3], /7 more lines/);
	assert.equal(head[0], "line0");
});

test("面板布局：左三右七、每行宽度精确等于渲染宽度", () => {
	const widths = [80, 100, 140];
	for (const width of widths) {
		const lines = renderPanel({
			width, bodyRows: 6, runs: [run(), run({ key: "1:1", number: 2, agent: "reviewer", status: "running" })],
			selected: 1, expanded: false, spinner: "⠋", theme,
			detail: (selected, paneWidth) => [`detail for ${selected.agent} @${paneWidth}`],
		}).map(stripVTControlCharacters);
		for (const line of lines) assert.equal(visibleWidth(line), width, `width ${width}: ${line}`);
		assert.match(lines[0], /subagents · 1\/2 done/);
		assert.doesNotMatch(lines[0], /⠋/, "标题不该再挂转圈");
		assert.ok(lines.some((line) => line.includes("⠋")), "运行中的那条仍然有转圈");
		assert.ok(lines.some((line) => line.includes("detail for reviewer")));
		assert.match(lines.at(-1) ?? "", /↑↓ select · enter expand · esc close/);
	}
});

test("左栏按 30% 分配并选中行带 ▸", () => {
	const width = 100;
	const lines = renderPanel({
		width, bodyRows: 4, runs: [run(), run({ key: "1:1", number: 2, agent: "reviewer" })],
		selected: 1, expanded: false, spinner: "⠋", theme, detail: () => [],
	}).map(stripVTControlCharacters);
	const body = lines.slice(1, 5);
	const divider = body[0].indexOf("│", 1);
	const leftWidth = divider - 1;
	assert.equal(leftWidth, Math.floor((width - 3) * 0.3));
	assert.ok(body[1].includes("▸ 2 reviewer"), body[1]);
	assert.ok(body[0].includes("  1 explore"), body[0]);
});

test("窗口过窄时退回一行提示而不是画坏框", () => {
	const lines = renderPanel({
		width: 20, bodyRows: 4, runs: [run()], selected: 0, expanded: false, spinner: "⠋", theme,
		detail: () => ["x"],
	}).map(stripVTControlCharacters);
	assert.equal(lines.length, 1);
	assert.match(lines[0], /window t/);
	assert.ok(visibleWidth(lines[0]) <= 20);
});

test("组件：↑↓ 换选中、enter 切展开、esc 关闭", () => {
	const runs = new SubagentRuns();
	const done: void[] = [];
	let renders = 0;
	const panel = new SubagentPanel({
		tui: { terminal: { rows: 30 }, requestRender: () => renders++ },
		theme: theme as never,
		keybindings: { matches: () => false },
		done: () => done.push(undefined),
		runs,
		closeKey: "alt+p",
	});
	runs.begin([{ agent: "explore", prompt: "a" }, { agent: "reviewer", prompt: "b" }]);
	const text = (): string => panel.render(80).map(stripVTControlCharacters).join("\n");
	assert.match(text(), /▸ 1 explore/);
	panel.handleInput("j");
	assert.match(text(), /▸ 2 reviewer/);
	panel.handleInput("k");
	assert.match(text(), /▸ 1 explore/);
	assert.match(text(), /enter expand/);
	panel.handleInput("\r");
	assert.match(text(), /enter collapse/);
	panel.handleInput("q");
	assert.equal(done.length, 1);
	assert.ok(renders > 0);
	panel.dispose();
});

test("面板可按当前打开键或 Esc 关闭，Alt+S 不会关闭", () => {
	const runs = new SubagentRuns();
	runs.begin([{ agent: "explore", prompt: "a" }]);
	const make = (closeKey?: string) => {
		const done: void[] = [];
		const panel = new SubagentPanel({
			tui: { terminal: { rows: 30 }, requestRender() {} },
			theme: theme as never,
			keybindings: { matches: () => false },
			done: () => done.push(undefined),
			runs,
			closeKey,
		});
		return { panel, done };
	};

	const toggle = make("alt+p");
	toggle.panel.handleInput("\u001bs");
	assert.equal(toggle.done.length, 0, "Alt+S 留给 pis");
	toggle.panel.handleInput("\u001bp");
	assert.equal(toggle.done.length, 1, "Alt+P 应该关掉面板");
	toggle.panel.dispose();

	const kitty = make("alt+p");
	kitty.panel.handleInput("\u001b[112;3u");
	assert.equal(kitty.done.length, 1, "Kitty 协议的 Alt+P 也要能关");
	kitty.panel.dispose();

	const ctrl = make("ctrl+p");
	ctrl.panel.handleInput("\u001bp");
	assert.equal(ctrl.done.length, 0, "改用 Ctrl+P 后 Alt+P 不应关闭面板");
	ctrl.panel.handleInput("\u0010");
	assert.equal(ctrl.done.length, 1, "Ctrl+P 应该关掉面板");
	ctrl.panel.dispose();

	const esc = make("alt+p");
	esc.panel.handleInput("\u001b");
	assert.equal(esc.done.length, 1, "Esc 仍然关闭");
	esc.panel.dispose();

	// 面板没有打开键信息时，普通字符不能误关。
	const plain = make(undefined);
	plain.panel.handleInput("s");
	assert.equal(plain.done.length, 0);
	plain.panel.dispose();
});
