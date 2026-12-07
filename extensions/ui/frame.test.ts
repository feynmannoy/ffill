import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { StepFrame, isExpanded, type FrameState, type FrameToken } from "./frame.ts";

const WIDTH = 80;

function makeState(overrides: Partial<FrameState> = {}): FrameState & { toggles: number } {
	const state = {
		title: "bash  npm test",
		status: "running" as const,
		brief: "…",
		body: [] as string[],
		hostExpanded: false,
		invalidate: () => {
			state.toggles += 1;
		},
		toggles: 0,
		...overrides,
	};
	return state as FrameState & { toggles: number };
}

function recordingTheme() {
	const tokens: FrameToken[] = [];
	const theme = {
		fg(token: FrameToken, text: string) {
			tokens.push(token);
			return text;
		},
		bold(text: string) {
			return text;
		},
	};
	return { theme, tokens };
}

function plainTheme() {
	return { fg: (_token: FrameToken, text: string) => text, bold: (text: string) => text };
}

function render(state: FrameState, role: "head" | "tail", width = WIDTH, pad = 1) {
	return [...new StepFrame(state, plainTheme(), role, pad).render(width)];
}

function assertExactWidth(lines: string[], width = WIDTH) {
	for (const line of lines) {
		assert.equal(visibleWidth(line), width, `行宽不等于 ${width}: ${JSON.stringify(line)}`);
	}
}

test("运行中：head 自己把框合上，黄框", () => {
	const state = makeState({ status: "running", brief: "running…" });
	const { theme, tokens } = recordingTheme();
	const lines = [...new StepFrame(state, theme, "head", 1).render(WIDTH)];

	assert.equal(lines.length, 3);
	assertExactWidth(lines);
	assert.match(lines[0], /^\s*╭─ ◐ bash {2}npm test/);
	assert.match(lines[0], /╮\s*$/);
	assert.match(lines[1], /running…/);
	assert.match(lines[2], /^\s*╰─+╯\s*$/);
	assert.deepEqual([...new Set(tokens)], ["warning"]);
});

test("成功且展开：head 只画顶边，tail 画正文和底边，绿框", () => {
	const state = makeState({
		status: "success",
		brief: "12 passed",
		body: ["line a", "line b"],
		hostExpanded: true,
		tailReady: true,
	});
	const { theme, tokens } = recordingTheme();
	const head = [...new StepFrame(state, theme, "head", 1).render(WIDTH)];
	const tail = [...new StepFrame(state, theme, "tail", 1).render(WIDTH)];

	assert.equal(head.length, 1);
	assertExactWidth([...head, ...tail]);
	assert.match(head[0], /✔ bash {2}npm test/);
	assert.equal(tail.length, 3);
	assert.match(tail[0], /line a/);
	assert.match(tail[2], /╰─+╯\s*$/);
	assert.equal(tokens.at(-1), "success");
});

test("跑动中展开：tail 已建出时 head 只画顶边，命令不画两遍", () => {
	const state = makeState({
		status: "running",
		brief: "running…",
		body: [""],
		command: ["# 意图：复测", "cd /tmp && sleep 10"],
		hostExpanded: true,
		tailReady: true,
	});
	const head = render(state, "head");
	const tail = render(state, "tail");

	assert.equal(head.length, 1, "head 不应该再自己合框");
	assert.match(head[0], /╭─ ◐/);
	assert.equal(tail.filter((line) => /❯ # 意图：复测/.test(line)).length, 1);
	assert.equal(tail.filter((line) => /cd \/tmp && sleep 10/.test(line)).length, 1);
	// 两条命令 / 分隔线 / running… / 底边
	assert.equal(tail.length, 5);
	assert.match(tail[2], /├─+┤/);
	assert.match(tail[3], /running…/);
	assert.match(tail[4], /╰─+╯/);
});

test("跑动中展开但 tail 还没建出：head 自己把框合上", () => {
	const state = makeState({ status: "running", brief: "running…", command: ["sleep 10"], hostExpanded: true });
	const head = render(state, "head");

	assert.equal(head.length, 4);
	assert.match(head[1], /❯ sleep 10/);
	assert.match(head.at(-2) ?? "", /running…/);
	assert.match(head.at(-1) ?? "", /╰─+╯/);
});

test("跑完但结果是空串：等价于没有输出，不白占一行", () => {
	const state = makeState({ status: "success", brief: "(no output)", body: [""], hostExpanded: true, tailReady: true });
	const tail = render(state, "tail");

	assert.equal(tail.length, 2);
	assert.match(tail[0], /\(no output\)/);
});

test("冲突标记：框头多一个 ⚠，宽度仍然精确", () => {
	const state = makeState({ status: "success", brief: "done", conflict: true });
	const lines = render(state, "head");

	assert.match(lines[0], /╭─ ✔ ⚠ bash {2}npm test/);
	assertExactWidth(lines);
});

test("冲突标记：展开时多一行解释，且不挤破边框", () => {
	const state = makeState({
		status: "success",
		brief: "done",
		body: ["line a"],
		hostExpanded: true,
		tailReady: true,
		conflict: true,
	});
	const head = render(state, "head");
	const tail = render(state, "tail");

	assert.ok(tail.some((line) => /自带渲染器.*已被 step-frames 覆盖/.test(line)), tail.join("\n"));
	assert.equal(tail.filter((line) => /⚠/.test(line)).length, 1);
	assertExactWidth([...head, ...tail]);
});

test("折叠时 tail 不画任何东西，框仍然闭合", () => {
	const state = makeState({ status: "success", brief: "12 passed", body: ["line a"], hostExpanded: false });
	const head = render(state, "head");
	const tail = render(state, "tail");

	assert.equal(head.length, 3);
	assert.deepEqual(tail, []);
});

test("失败：红框 + ✖", () => {
	const state = makeState({ status: "error", brief: "error: command failed" });
	const { theme, tokens } = recordingTheme();
	const lines = [...new StepFrame(state, theme, "head", 1).render(WIDTH)];

	assert.match(lines[0], /✖ bash {2}npm test/);
	assert.deepEqual([...new Set(tokens)], ["error"]);
	assertExactWidth(lines);
});

test("任何宽度都不溢出，窄时先丢徽标再压标题", () => {
	const title = "read src/some/really/long/path/to/a/file.ts";
	for (let width = 20; width <= 80; width += 1) {
		const state = makeState({ status: "success", badge: "1.2s", title });
		assertExactWidth(render(state, "head", width), width);
	}
	assert.match(render(makeState({ badge: "1.2s", title }), "head", 40)[0], /1\.2s/);
	assert.doesNotMatch(render(makeState({ badge: "1.2s", title }), "head", 16)[0], /1\.2s/);
});

test("超窄终端退回一行纯文本", () => {
	const state = makeState({ title: "bash  npm test" });
	const lines = render(state, "head", 12);
	assert.equal(lines.length, 1);
	assertExactWidth(lines, 12);
});

test("正文里的 ANSI 与中日韩宽字符都不会撑破边框", () => {
	const ansi = "\x1b[31m错误：编译失败\x1b[0m while building";
	const state = makeState({ status: "error", brief: "编译失败", body: [ansi], hostExpanded: true });
	const lines = [...render(state, "head"), ...render(state, "tail")];

	assertExactWidth(lines);
	assert.ok(lines.some((line) => line.includes("错误：编译失败")));
});

test("主题没有这个 token 时不抛异常，只丢颜色：框仍然闭合、宽度不变", () => {
	const calls: string[] = [];
	const theme = {
		fg(token: FrameToken, text: string) {
			calls.push(token);
			throw new Error(`Unknown theme color: ${token}`);
		},
		bold: (text: string) => text,
	};
	const state = makeState({ status: "running", brief: "running…", body: ["line a"], hostExpanded: true, tailReady: true });

	const head = [...new StepFrame(state, theme, "head", 1).render(WIDTH)];
	const tail = [...new StepFrame(state, theme, "tail", 1).render(WIDTH)];

	assertExactWidth([...head, ...tail]);
	assert.match(head[0], /╭─ ◐ bash {2}npm test/);
	assert.match(tail.at(-1) ?? "", /╰─+╯/);
	// 同一主题下每个 token 只试一次，不在渲染热路径上反复抛异常
	assert.equal(calls.length, 2, `每个 token 应该只试一次，实际：${calls.join(",")}`);
	assert.deepEqual([...calls].sort(), ["dim", "warning"]);
});

test("outputPad 是两侧缩进，总宽仍是终端宽度", () => {
	const state = makeState({ status: "success", brief: "done", body: ["a"], hostExpanded: true });
	const head = render(state, "head", WIDTH, 2);
	const tail = render(state, "tail", WIDTH, 2);

	assert.ok(head[0].startsWith("  ╭"));
	assertExactWidth([...head, ...tail]);
});

test("单击切换折叠并请求重绘，第二次单击翻回去", () => {
	const state = makeState({ status: "success", brief: "done" });
	const frame = new StepFrame(state, plainTheme(), "head", 1);

	const result = frame.handleMouse({ type: "click", button: "left" } as never);
	assert.deepEqual(result, { handled: true, render: true });
	assert.equal(state.override, true);
	assert.equal(isExpanded(state), true);

	frame.handleMouse({ type: "click", button: "left" } as never);
	assert.equal(isExpanded(state), false);
	assert.equal(state.toggles, 2);
});

test("非左键或非 click 事件不处理", () => {
	const state = makeState();
	const frame = new StepFrame(state, plainTheme(), "head", 1);
	assert.equal(frame.handleMouse({ type: "press", button: "left" } as never), undefined);
	assert.equal(frame.handleMouse({ type: "click", button: "right" } as never), undefined);
	assert.equal(state.toggles, 0);
});

test("单行覆盖优先于 pi 的全局展开态", () => {
	const state = makeState({ hostExpanded: true, override: false, status: "success", body: ["x"] });
	assert.equal(isExpanded(state), false);
});
