/**
 * 集成验证：用 pi 自己的 ToolExecutionComponent 真实渲染一遍。
 *
 * 单测只能证明我的组件画得对，这个用例证明它能被 pi 的容器接住：
 * renderShell="self" 生效、两个槽位拼成一个闭合框、宽度不溢出、点击能穿过容器。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ToolExecutionComponent, initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { registerStepFrames } from "./step-frames.ts";

initTheme("dark", false);

interface CapturedRenderers {
	renderShell?: string;
	renderCall?: (args: unknown, theme: unknown, ctx: unknown) => { render(width: number): readonly string[] };
	renderResult?: (
		result: unknown,
		options: { expanded: boolean; isPartial: boolean },
		theme: unknown,
		ctx: unknown,
	) => { render(width: number): readonly string[] };
}

/** 抓一份真实注册出来的渲染器定义，不启动 pi。 */
function captureRenderers(
	toolName = "bash",
	base: Record<string, unknown> = {
		name: toolName,
		label: toolName,
		description: `built-in ${toolName}`,
		parameters: {},
		async execute() {
			throw new Error("集成测试不应该执行工具");
		},
	},
): CapturedRenderers {
	let captured: CapturedRenderers | undefined;
	registerStepFrames({
		registerToolRenderer(resolver: (name: string, next: () => unknown) => CapturedRenderers) {
			captured = resolver(toolName, () => ({ ...base, name: toolName, label: toolName }));
		},
		registerMarkdownTransformer() {},
	} as never);
	assert.ok(captured, "扩展没有注册出任何东西");
	return captured;
}

const noopUi = { requestRender() {} };

function makeComponent(renderers: CapturedRenderers, cwd = "/tmp") {
	return new ToolExecutionComponent(
		"bash",
		"call-1",
		{ command: "npm test" },
		{ outputPad: 1 },
		renderers as never,
		noopUi as never,
		cwd,
	);
}

/** 模拟“另一个扩展注册的工具，已经自带渲染器”。 */
function otherExtensionBase(): Record<string, unknown> {
	return {
		parameters: {},
		async execute() {
			throw new Error("集成测试不应该执行工具");
		},
		renderCall: () => new (class {
			render() {
				return ["OTHER EXTENSION CARD"];
			}
			invalidate() {}
		})(),
	};
}

/** 空行是 pi 容器自己加的间隔，不参与宽度校验。 */
function widths(lines: readonly string[], width: number) {
	for (const line of lines) {
		if (line.trim() === "") continue;
		assert.equal(visibleWidth(line), width, `行宽不等于 ${width}: ${JSON.stringify(line)}`);
	}
}

/** 抓一份 markdown transformer。 */
function captureTransformer(): (markdown: string, info: { messageType: string }) => string {
	let transformer: ((markdown: string, info: { messageType: string }) => string) | undefined;
	registerStepFrames({
		registerToolRenderer() {},
		registerMarkdownTransformer(fn: (markdown: string, info: { messageType: string }) => string) {
			transformer = fn;
		},
	} as never);
	assert.ok(transformer, "没有注册 markdown transformer");
	return transformer;
}

test("思维链加框头与左侧竖线，其它消息原样通过", () => {
	const transform = captureTransformer();
	const out = transform("先看文件\n再看测试", { messageType: "assistant-thinking" });
	assert.match(out, /^╭─ 💭 thinking ─/);
	assert.match(out, /^> 先看文件$/m);
	assert.match(out, /^> 再看测试$/m);
	assert.match(out, /╰─$/);
	assert.equal(transform("普通回答", { messageType: "assistant" }), "普通回答");
	assert.equal(transform("用户输入", { messageType: "user" }), "用户输入");
});

test("扩展注册的是 self shell，且两个槽位都在", () => {
	const renderers = captureRenderers();
	assert.equal(renderers.renderShell, "self");
	assert.equal(typeof renderers.renderCall, "function");
	assert.equal(typeof renderers.renderResult, "function");
});

test("运行中：pi 的容器渲染出闭合的黄色框", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	const lines = component.render(80).filter((line) => line.trim() !== "");

	assert.ok(lines.length >= 3, `行数过少: ${lines.length}`);
	widths(component.render(80), 80);
	assert.match(lines[0], /╭─ ◐ npm test/);
	assert.match(lines.at(-1) ?? "", /╰─+╯/);
	// 运行中应当是 warning 色（黄），不是成功绿
	assert.ok(lines[0].includes("\x1b["), "边框没有着色");
});

test("完成后：结果进入同一个框，折叠态只剩三行", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	component.updateResult(
		{ content: [{ type: "text", text: "PASS a\nPASS b" }], details: undefined, isError: false, durationMs: 420 },
		false,
	);

	const lines = component.render(80).filter((line) => line.trim() !== "");
	widths(component.render(80), 80);
	assert.equal(lines.length, 3);
	assert.match(lines[0], /╭─ ✔ npm test/);
	assert.match(lines[0], /420ms/);
	assert.match(lines[1], /PASS a {2}\(\+1\)/);
	assert.match(lines[2], /╰─+╯/);
});

test("读取 Skill：标题用父目录，折叠和展开都保留专用边框色", () => {
	function renderRead(path: string) {
		const component = new ToolExecutionComponent(
			"read", "read-1", { path }, { outputPad: 1 },
			captureRenderers("read") as never, noopUi as never, "/tmp",
		);
		component.markExecutionStarted();
		const running = component.render(80).filter((line) => line.trim());
		component.updateResult(
			{ content: [{ type: "text", text: "---\nname: not-the-folder\n---" }], details: undefined, isError: false },
			false,
		);
		const collapsed = component.render(80).filter((line) => line.trim());
		component.setExpanded(true);
		const expanded = component.render(80).filter((line) => line.trim());
		return { running, collapsed, expanded };
	}

	const skill = renderRead("skills/ego-browser/SKILL.md");
	const plain = renderRead("skills/ego-browser/README.md");
	assert.match(skill.running[0], /◐ read skill: ego-browser/);
	assert.match(skill.collapsed[0], /✔ read skill: ego-browser/);
	assert.match(skill.collapsed[1], /3 lines/);
	assert.ok(skill.expanded.some((line) => line.includes("name: not-the-folder")));
	assert.match(plain.collapsed[0], /✔ read README.md/);

	const color = skill.collapsed[0].match(/^ +(\x1b\[[\d;]+m)╭/)?.[1];
	assert.ok(color, "Skill 边框没有着色");
	assert.ok(!plain.collapsed[0].startsWith(` ${color}`));
	for (const lines of [skill.running, skill.collapsed, skill.expanded]) {
		widths(lines, 80);
		assert.ok(lines.every((line) => line.startsWith(` ${color}`)));
	}
});

test("多行命令：标题压成一段，展开能看到完整命令", () => {
	const command = "cd /tmp && python3 - <<'PY'\np='docs/x.md'\ns=open(p).read()\nprint(s[:10])\nPY";
	const component = new ToolExecutionComponent(
		"bash",
		"call-heredoc",
		{ command },
		{ outputPad: 1 },
		captureRenderers() as never,
		noopUi as never,
		"/tmp",
	);
	component.markExecutionStarted();
	component.setExpanded(false);
	const collapsed = component.render(80).filter((line) => line.trim() !== "");
	assert.match(collapsed[0], /╭─ ◐ cd · python3 - ⟨heredoc⟩/);
	assert.equal(collapsed.length, 3);

	component.setExpanded(true);
	const expanded = component.render(80).filter((line) => line.trim() !== "");
	widths(component.render(80), 80);
	assert.match(expanded[1], /❯ cd \/tmp && python3 - <</);
	assert.match(expanded[2], /p='docs\/x\.md'/);
	assert.match(expanded.at(-1) ?? "", /╰─+╯/);
});

test("跑动中还没有任何输出时显示 running…，不是 (no output)", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	component.updateResult({ content: [], isError: false } as never, true);
	const lines = component.render(80).filter((line) => line.trim() !== "");
	assert.match(lines[1], /running…/);
	assert.doesNotMatch(lines[1], /no output/);
});

test("跑动中展开：命令只出现一次（head 不再和 tail 重复）", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	component.setExpanded(true);
	// pi 的增量结果：isPartial=true，输出还是空的
	component.updateResult({ content: [{ type: "text", text: "" }], isError: false } as never, true);

	const rendered = component.render(80);
	widths(rendered, 80);
	const lines = rendered.filter((line) => line.trim() !== "");
	assert.equal(lines.filter((line) => /❯ npm test/.test(line)).length, 1, "命令被画了不只一次");
	assert.equal(lines.filter((line) => /running…/.test(line)).length, 1);
	assert.match(lines[0], /╭─ ◐ npm test/);
	assert.match(lines.at(-1) ?? "", /╰─+╯/);
});

test("跑动中推来的增量结果不能让框变绿", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	// pi 的行为：tool_execution_update → updateResult({...partial, isError:false}, isPartial=true)
	component.updateResult({ content: [{ type: "text", text: "step 1/3" }], isError: false } as never, true);

	const lines = component.render(80).filter((line) => line.trim() !== "");
	assert.match(lines[0], /╭─ ◐ npm test/, "增量结果期间必须还是运行中");
	assert.doesNotMatch(lines[0], /✔/);
	assert.match(lines[1], /step 1\/3/);
	assert.match(lines.at(-1) ?? "", /╰─+╯/);

	// 真正结束后才转绿
	component.updateResult(
		{ content: [{ type: "text", text: "step 3/3 done" }], details: undefined, isError: false, durationMs: 5000 },
		false,
	);
	assert.match(component.render(80).join("\n"), /╭─ ✔ npm test/);
});

test("失败的结果渲染成红框", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	component.updateResult(
		{ content: [{ type: "text", text: "error: exit 1" }], details: undefined, isError: true, durationMs: 1200 },
		false,
	);

	const lines = component.render(80).filter((line) => line.trim() !== "");
	assert.match(lines[0], /╭─ ✖ npm test/);
	assert.match(lines[1], /error: exit 1/);
});

test("展开后正文完整出现在框内，且每行都不溢出", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	component.updateResult(
		{ content: [{ type: "text", text: "PASS a\nPASS b\nPASS c" }], details: undefined, isError: false, durationMs: 90 },
		false,
	);
	component.setExpanded(true);

	const lines = component.render(80).filter((line) => line.trim() !== "");
	widths(component.render(80), 80);
	// 顶边 + 命令 1 行 + 分隔 + 3 行输出 + 底边
	assert.equal(lines.length, 7);
	assert.match(lines[1], /❯ npm test/);
	assert.match(lines[2], /├─+┤/);
	assert.match(lines[3], /PASS a/);
	assert.match(lines[5], /PASS c/);
	assert.match(lines.at(-1) ?? "", /╰─+╯/);
});

test("窄终端下 pi 的容器也不会画出超宽行", () => {
	for (const width of [40, 24, 18]) {
		const component = makeComponent(captureRenderers());
		component.markExecutionStarted();
		component.updateResult(
			{ content: [{ type: "text", text: "行一\n行二 with some long ascii text here" }], details: undefined, isError: false, durationMs: 90 },
			false,
		);
		component.setExpanded(true);
		widths(component.render(width), width);
	}
});

test("超窄终端在折叠和展开时都只显示一次标题", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	component.updateResult({ content: [{ type: "text", text: "OK" }], details: undefined, isError: false }, false);
	for (const expanded of [false, true]) {
		component.setExpanded(expanded);
		const lines = component.render(14);
		widths(lines, 14);
		assert.equal(lines.filter((line) => line.includes("npm test")).length, 1);
	}
});

test("点击能穿过 pi 的容器到达框，并切换折叠", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	component.updateResult(
		{ content: [{ type: "text", text: "PASS a\nPASS b" }], details: undefined, isError: false, durationMs: 90 },
		false,
	);

	const before = component.render(80).filter((line) => line.trim() !== "").length;
	const result = component.handleMouse({ type: "click", button: "left", x: 10, y: 2, width: 80 } as never);
	assert.ok(result?.handled, "点击没有被处理");

	const after = component.render(80).filter((line) => line.trim() !== "").length;
	assert.ok(after > before, `点击后没有展开：${before} -> ${after}`);
});

test("别的扩展自带渲染器的工具：框头标 ⚠，展开给出人话解释", () => {
	const renderers = captureRenderers("fixture_tool", otherExtensionBase());
	const component = new ToolExecutionComponent(
		"fixture_tool",
		"call-fixture",
		{ prompt: "review the diff" },
		{ outputPad: 1 },
		renderers as never,
		noopUi as never,
		"/tmp",
	);
	component.markExecutionStarted();
	component.updateResult(
		{ content: [{ type: "text", text: "done" }], details: undefined, isError: false, durationMs: 90 },
		false,
	);

	const collapsed = component.render(80).filter((line) => line.trim() !== "");
	assert.match(collapsed[0], /╭─ ✔ ⚠ fixture_tool/);
	assert.equal(collapsed.filter((line) => /⚠/.test(line)).length, 1, "折叠时只该有一个 ⚠");
	widths(component.render(80), 80);

	component.setExpanded(true);
	const expanded = component.render(80).filter((line) => line.trim() !== "");
	assert.ok(
		expanded.some((line) => /自带渲染器.*已被 step-frames 覆盖/.test(line)),
		`展开后没有解释行：\n${expanded.join("\n")}`,
	);
	widths(component.render(80), 80);
});

test("pi 自己的内置工具不标 ⚠（它们的渲染器就是默认渲染）", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	component.updateResult({ content: [{ type: "text", text: "ok" }], details: undefined, isError: false, durationMs: 5 }, false);

	const lines = component.render(80).filter((line) => line.trim() !== "");
	assert.match(lines[0], /╭─ ✔ npm test/);
	assert.doesNotMatch(lines.join("\n"), /⚠/);
});

test("未跳过的工具都能被框住（内置 / MCP / 扩展工具 / 无渲染器的第三方）", () => {
	// 带自己 renderCall 的 base：模拟第三方工具的原有渲染器
	const withOwn = () => ({ ...otherExtensionBase() });
	const cases: Array<[string, Record<string, unknown>]> = [
		["bash", { parameters: {}, execute() {} }],
		["read", { parameters: {}, execute() {} }],
		["powershell", { parameters: {}, execute() {} }],
		["tool_search", { parameters: {}, execute() {} }],
		["mcp__fixture__search", withOwn()],
		["web_search", withOwn()],
	];

	for (const [name, base] of cases) {
		const renderers = captureRenderers(name, base);
		assert.equal(renderers.renderShell, "self", `${name} 没有接管外框`);
		assert.equal(typeof renderers.renderCall, "function", `${name} 没有框`);

		const component = new ToolExecutionComponent(
			name,
			`call-${name}`,
			{ command: "npm test", path: "/tmp/a/b.md" },
			{ outputPad: 1 },
			renderers as never,
			noopUi as never,
			"/tmp",
		);
		component.markExecutionStarted();
		component.updateResult({ content: [{ type: "text", text: "ok" }], details: undefined, isError: false, durationMs: 5 }, false);

		const rendered = component.render(80);
		widths(rendered, 80);
		const lines = rendered.filter((line) => line.trim() !== "");
		assert.match(lines[0], /╭─ ✔ /, `${name} 的框头不对：${lines[0]}`);
		assert.match(lines.at(-1) ?? "", /╰─+╯/, `${name} 的框没闭上`);
		if (name === "web_search") assert.doesNotMatch(lines.join("\n"), /⚠/);
	}
});

test("扩展自带的跳过规则保留 codemode 的原渲染器", () => {
	const base = otherExtensionBase();
	const renderers = captureRenderers("codemode", base);
	assert.equal(renderers.renderShell, undefined);
	assert.equal(renderers.renderCall, base.renderCall);
});

test("subagent 也套框，标题带角色名和面板快捷键，且不标 ⚠", () => {
	(globalThis as unknown as Record<symbol, unknown>)[Symbol.for("ffill.subagent.panel.v1")] = "Alt+S";
	try {
		const base = otherExtensionBase();
		const renderers = captureRenderers("subagent", base);
		assert.equal(renderers.renderShell, "self");
		const component = new ToolExecutionComponent(
			"subagent",
			"call-subagent",
			{ calls: [{ agent: "explore", prompt: "a" }, { agent: "reviewer", prompt: "b" }] },
			{ outputPad: 1 },
			renderers as never,
			noopUi as never,
			"/tmp",
		);
		component.markExecutionStarted();
		component.updateResult(
			{ content: [{ type: "text", text: "2/2 succeeded" }], details: undefined, isError: false, durationMs: 5 },
			false,
		);
		const lines = component.render(90).filter((line) => line.trim() !== "");
		widths(lines, 90);
		assert.match(lines[0], /╭─ ✔ subagent explore, reviewer · Alt\+S /);
		assert.doesNotMatch(lines.join("\n"), /⚠/);
		assert.match(lines.at(-1) ?? "", /╰─+╯/);
	} finally {
		delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for("ffill.subagent.panel.v1")];
	}
});
