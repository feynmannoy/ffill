/**
 * 集成验证：用 pi 自己的 ToolExecutionComponent 真实渲染一遍。
 *
 * 单测只能证明我的组件画得对，这个用例证明它能被 pi 的容器接住：
 * renderShell="self" 生效、两个槽位拼成一个闭合框、宽度不溢出、点击能穿过容器。
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { ToolExecutionComponent, initTheme } from "@earendil-works/pi-coding-agent";
import { styleText, visibleWidth } from "@earendil-works/pi-tui";
import { registerStepFrames } from "./step-frames.ts";

initTheme("dark", false);

const shutdowns: Array<() => void> = [];
afterEach(() => shutdowns.splice(0).forEach((shutdown) => shutdown()));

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
		on(event: string, fn: () => void) {
			if (event === "session_shutdown") shutdowns.push(fn);
		},
	} as never);
	assert.ok(captured, "扩展没有注册出任何东西");
	return captured;
}

const noopUi = { requestRender() {} };

function makeComponent(renderers: CapturedRenderers, cwd = "/tmp", ui = noopUi) {
	return new ToolExecutionComponent(
		"bash",
		"call-1",
		{ command: "npm test" },
		{ outputPad: 1 },
		renderers as never,
		ui as never,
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
		on() {},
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

test("运行时真实 Pi 容器刷新转圈，完成和关闭后停止请求重绘", async () => {
	let redraws = 0;
	const component = makeComponent(captureRenderers(), "/tmp", { requestRender: () => { redraws++; } });
	const rows = () => component.render(80).filter((line) => line.trim());
	component.markExecutionStarted();
	const first = rows()[0];
	assert.match(stripVTControlCharacters(first), /╭─ [⠋-⣿] bash npm test/);
	assert.match(rows().at(-1) ?? "", /╰─+╯/);
	assert.ok(first.includes("\x1b["), "边框没有着色");
	widths(rows(), 80);
	const started = redraws;
	await wait(140);
	assert.ok(redraws > started, "等待期间没有触发重绘");
	assert.notEqual(rows()[0], first, "转圈没有改变");
	component.updateResult({ content: [{ type: "text", text: "ok" }], isError: false }, false);
	assert.match(stripVTControlCharacters(rows()[0]), /╭─ ✓ bash npm test/);
	const completed = redraws;
	await wait(140);
	assert.equal(redraws, completed);
	const pending = makeComponent(captureRenderers(), "/tmp", { requestRender: () => { redraws++; } });
	pending.markExecutionStarted();
	shutdowns.at(-1)!();
	const closed = redraws;
	await wait(140);
	assert.equal(redraws, closed);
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
	assert.match(stripVTControlCharacters(lines[0]), /╭─ ✓ bash npm test/);
	assert.match(lines[0], /420ms/);
	assert.match(lines[1], /PASS a {2}\(\+1\)/);
	assert.match(lines[2], /╰─+╯/);
});

test("读取 Skill：标题用父目录，折叠和展开与普通 read 使用同一框色", () => {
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
	assert.match(stripVTControlCharacters(skill.running[0]), /[⠋-⣿] read skill: ego-browser/);
	assert.match(stripVTControlCharacters(skill.collapsed[0]), /✓ read skill: ego-browser/);
	assert.match(skill.collapsed[1], /3 lines/);
	assert.ok(skill.expanded.some((line) => line.includes("name: not-the-folder")));
	assert.match(stripVTControlCharacters(plain.collapsed[0]), /✓ read README.md/);

	const color = skill.collapsed[0].match(/^ +(\x1b\[[\d;]+m)╭/)?.[1];
	assert.ok(color, "Skill 边框没有着色");
	assert.ok(plain.collapsed[0].startsWith(` ${color}`));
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
	assert.match(stripVTControlCharacters(collapsed[0]), /╭─ [⠋-⣿] bash cd · python3 - ⟨heredoc⟩/);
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
	assert.match(stripVTControlCharacters(lines[0]), /╭─ [⠋-⣿] bash npm test/);
	assert.match(lines.at(-1) ?? "", /╰─+╯/);
});

test("收到增量结果时继续转圈，最终结果才显示钩", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	// pi 的行为：tool_execution_update → updateResult({...partial, isError:false}, isPartial=true)
	component.updateResult({ content: [{ type: "text", text: "step 1/3" }], isError: false } as never, true);

	const lines = component.render(80).filter((line) => line.trim() !== "");
	assert.match(stripVTControlCharacters(lines[0]), /╭─ [⠋-⣿] bash npm test/, "增量结果期间必须还是运行中");
	assert.doesNotMatch(lines[0], /✓/);
	assert.match(lines[1], /step 1\/3/);
	assert.match(lines.at(-1) ?? "", /╰─+╯/);

	// 真正结束后才显示钩
	component.updateResult(
		{ content: [{ type: "text", text: "step 3/3 done" }], details: undefined, isError: false, durationMs: 5000 },
		false,
	);
	assert.match(stripVTControlCharacters(component.render(80).join("\n")), /╭─ ✓ bash npm test/);
});

test("深浅主题只给工具名分组，边框和状态颜色不随结果变化", () => {
	const cases = [["read", "lookup"], ["fetch_content", "lookup"], ["web_search", "lookup"], ["tool_search", "lookup"],
		["write", "change"], ["edit", "change"], ["bash", "neutral"], ["subagent", "neutral"],
		["mcp__fixture__search", "neutral"], ["new_extension_tool", "neutral"], ["codemode", "neutral"]] as const;
	const args = { path: "test.md", command: "npm test" };
	for (const appearance of ["dark", "light"] as const) {
		const theme = {
			appearance,
			style: (text: string, options: Parameters<typeof styleText>[1]) => styleText(text, options, "truecolor"),
			fg: (_token: string, text: string) => text,
			bold: (text: string) => text,
		};
		const rgb = (line: string, needle: string) => {
			const at = line.indexOf(needle);
			assert.ok(at >= 0, `找不到 ${needle}: ${line}`);
			return [...line.slice(0, at).matchAll(/\x1b\[(38;2;\d+;\d+;\d+|39)m/g)].at(-1)?.[1];
		};
		const groupColors = new Map<string, string>();
		const borderColors = new Set<string>();
		const statusColors = new Set<string>();
		for (const [name, group] of cases) {
			const nativeSlot = () => ({ render: () => ["native content"], invalidate() {} });
			const renderers = captureRenderers(name, name === "codemode" ? { renderCall: nativeSlot, renderResult: nativeSlot } : undefined);
			const ctx = { args, isPartial: true, state: {}, invalidate() {} };
			const head = renderers.renderCall!(args, theme, ctx);
			const running = head.render(80)[0];
			const color = rgb(running, name);
			assert.ok(color?.startsWith("38;2;"), name);
			assert.equal(groupColors.get(group) ?? color, color);
			groupColors.set(group, color!);
			const border = rgb(running, "╭");
			assert.ok(border?.startsWith("38;2;"));
			borderColors.add(border!);
			const status = rgb(running, "⠋");
			assert.ok(status?.startsWith("38;2;"));
			statusColors.add(status!);
			if (name === "read" || name === "bash") {
				assert.equal(rgb(running, name === "read" ? "test.md" : "npm test"), "39", "参数不应继承工具名的颜色");
			}
			for (const [isError, mark] of [[false, "✓"], [true, "×"]] as const) {
				const tail = renderers.renderResult!({ content: [{ type: "text", text: "test" }] }, { expanded: true, isPartial: false }, theme,
					{ ...ctx, isPartial: false, isError });
				const [completed] = head.render(80);
				const expanded = tail.render(80);
				assert.equal(rgb(completed, "╭"), border);
				assert.equal(rgb(completed, "╮"), border);
				assert.equal(rgb(expanded.find((line) => line.includes("│")) ?? "", "│"), border);
				assert.equal(rgb(expanded.at(-1) ?? "", "╰"), border);
				assert.equal(rgb(completed, mark), status);
				assert.equal(rgb(completed, name), color);
			}
		}
		assert.equal(new Set(groupColors.values()).size, 3);
		assert.equal(borderColors.size, 1);
		assert.equal(statusColors.size, 1);
	}
});

test("失败结果在同色框里显示叉和错误摘要", () => {
	const component = makeComponent(captureRenderers());
	component.markExecutionStarted();
	component.updateResult(
		{ content: [{ type: "text", text: "error: exit 1" }], details: undefined, isError: true, durationMs: 1200 },
		false,
	);

	const lines = component.render(80).filter((line) => line.trim() !== "");
	assert.match(stripVTControlCharacters(lines[0]), /╭─ × bash npm test/);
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
		assert.equal(lines.filter((line) => stripVTControlCharacters(line).includes("bash npm")).length, 1);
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
	assert.match(stripVTControlCharacters(collapsed[0]), /╭─ ✓ ⚠ fixture_tool/);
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
	assert.match(stripVTControlCharacters(lines[0]), /╭─ ✓ bash npm test/);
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
		["fetch_content", withOwn()],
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
		assert.match(stripVTControlCharacters(lines[0]), /╭─ ✓ /, `${name} 的框头不对：${lines[0]}`);
		assert.match(lines.at(-1) ?? "", /╰─+╯/, `${name} 的框没闭上`);
		if (name === "web_search" || name === "fetch_content") assert.doesNotMatch(lines.join("\n"), /⚠/);
	}
});

test("codemode 缺少原生渲染槽时不接管", () => {
	const base = otherExtensionBase();
	const renderers = captureRenderers("codemode", base);
	assert.equal(renderers.renderShell, undefined);
	assert.equal(renderers.renderCall, base.renderCall);
});

test("codemode 套框后保留 Pi 的脚本、增量子调用、费用、计时与展开", async () => {
	// 仅测试依赖宿主内部模块；扩展通过公开的 next() 获取渲染器。
	const host = import.meta.resolve("@earendil-works/pi-coding-agent");
	const { codemodeRenderers } = await import(new URL("./extensions/codemode/renderer.js", host).href);
	const command = "# Intention : Run the UI tests\nnpm test";
	const code = [
		'const file = await tools.read({ path: "README.md" });',
		...Array.from({ length: 8 }, (_, i) => `// script line ${i + 2}`),
		`await tools.bash({ command: ${JSON.stringify(command)} });`,
		"return file;",
	].join("\n");
	const component = new ToolExecutionComponent(
		"codemode", "code-1", { code },
		{ outputPad: 1 }, captureRenderers("codemode", codemodeRenderers) as never, noopUi as never, "/tmp",
	);
	const call = { name: "read", args: "README.md", status: "running" };
	const bash = { name: "bash", args: JSON.stringify({ timeout: 7, command }), status: "ok", durationMs: 30 };
	const render = () => stripVTControlCharacters(component.render(80).join("\n"));
	component.markExecutionStarted();
	try {
		assert.match(render(), /╭─ [⠋-⣿] codemode/);
		assert.match(render(), /tools\.read/);
		assert.match(render(), /\+5 lines · click to expand script/);
		assert.doesNotMatch(render(), /return file/);
		assert.match(render(), /╰─+╯/);
		component.updateResult({ content: [], details: { calls: [call] }, isError: false }, true);
		assert.match(render(), /╭─ [⠋-⣿] codemode/);
		assert.match(render(), /… read README\.md/);
		assert.match(render(), /Elapsed/);
	} finally {
		component.updateResult({
			content: [
				{ type: "text", text: "Script failed\nWall time 0.420 seconds\nOutput:\n" },
				{ type: "text", text: "Partial output\nScript error: read failed" },
			],
			details: { calls: [
				{ ...call, status: "error", durationMs: 40, cost: 0.02, error: "README was not found" },
				bash,
				{ ...bash, args: '{"command":"# Intent: truncated...' },
			] },
			isError: true,
			durationMs: 420,
		}, false);
	}
	widths(component.render(80), 80);
	const collapsed = render();
	assert.match(collapsed, /╭─ × codemode/);
	assert.match(collapsed, /✗ read README\.md 40ms \$0\.02/);
	assert.match(collapsed, /Took 0\.4s/);
	assert.match(collapsed, /Script error: read failed/);
	assert.match(collapsed, /✓ bash · Run the UI tests 30ms/);
	assert.match(collapsed, /✓ bash \{"command":"# Intent: truncated\.\.\./);
	assert.doesNotMatch(collapsed, /Script failed\nWall time|README was not found|"timeout":7|⚠/);
	const click = (y: number) => assert.ok(component.handleMouse({ type: "click", button: "left", x: 10, y, width: 80 } as never)?.handled);
	click(1); // Tool title expands the result, not the script.
	assert.match(render(), /README was not found/);
	assert.match(render(), /✓ bash \{"timeout":7,"command":"# Intention/);
	assert.doesNotMatch(render(), /✓ bash · Run the UI tests/);
	assert.doesNotMatch(render(), /return file/);
	const scriptHintRow = render().split("\n").findIndex((line) => line.includes("click to expand script"));
	assert.ok(scriptHintRow > 0);
	click(scriptHintRow);
	assert.match(render(), /return file/);
	assert.match(render(), /README was not found/);
	click(1); // The full script stays open when only the result is closed.
	assert.match(render(), /return file/);
	assert.doesNotMatch(render(), /README was not found/);
	component.setExpanded(true); // Pi's global keyboard toggle takes over again.
	assert.match(render(), /README was not found/);
	assert.match(render(), /✓ bash \{"timeout":7,"command"/);
	component.setExpanded(false);
	assert.doesNotMatch(render(), /README was not found|return file/);
	for (const width of [12, 24, 40]) {
		assert.ok(component.render(width).every((line) => visibleWidth(line) <= width));
	}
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
		assert.match(stripVTControlCharacters(lines[0]), /╭─ ✓ subagent explore, reviewer · Alt\+S /);
		assert.doesNotMatch(lines.join("\n"), /⚠/);
		assert.match(lines.at(-1) ?? "", /╰─+╯/);
	} finally {
		delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for("ffill.subagent.panel.v1")];
	}
});
