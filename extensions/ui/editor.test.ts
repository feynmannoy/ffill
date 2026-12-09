import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { CURSOR_MARKER, getKeybindings, visibleWidth } from "@earendil-works/pi-tui";
import { PromptEditor, registerPromptEditor } from "./editor.ts";

function makeEditor() {
	const tui = { terminal: { rows: 24 }, requestRender() {} };
	const editorTheme = { borderColor: (text: string) => text, selectList: {} as never };
	return new PromptEditor(tui as never, editorTheme, getKeybindings() as never, () => ({
		fg: (_color: string, value: string) => `\x1b[37m${value}\x1b[39m`,
		appearance: "dark" as const,
	}));
}

function text(line: string): string {
	return stripVTControlCharacters(line.replaceAll(CURSOR_MARKER, ""));
}

test("只改首个可见编辑行，保留原生光标和 CJK 换行列宽", () => {
	const editor = makeEditor();
	editor.setPaddingX(0);
	editor.focused = true;
	assert.equal(editor.getPaddingX(), 2);
	const empty = editor.render(20);
	assert.match(text(empty[1]), /^> /);
	assert.ok(empty[1].includes(CURSOR_MARKER));
	editor.setText("中文示例一二三四五六七八九十");
	const lines = editor.render(16);
	assert.match(text(lines[1]), /^> 中文/);
	assert.match(text(lines[2]), /^  /);
	assert.equal(lines.filter((line) => text(line).startsWith("> ")).length, 1);
	assert.ok(lines.every((line) => visibleWidth(text(line)) <= 16));
	assert.doesNotMatch(text(editor.render(4)[1]), /^>/);
});

test("输入框边框用蓝色，且只影响边框", () => {
	const editor = makeEditor();
	editor.setText("hi");
	const lines = editor.render(24);
	const blue = "\x1b[38;2;122;168;224m";
	assert.ok(lines[0].includes(blue), "上边框不是蓝色");
	assert.ok((lines.at(-1) ?? "").includes(blue), "下边框不是蓝色");
	// 提示符 `>` 也是同一支蓝，但正文不着色：一行里只出现一次蓝色转义。
	assert.ok(lines[1].includes(`${blue}>`), "提示符不是蓝色");
	assert.equal(lines[1].split(blue).length - 1, 1, "正文被染蓝了");
	assert.match(text(lines[0]), /^─+$/u);
	assert.match(text(lines.at(-1) ?? ""), /^─+$/u);
});

test("推理档位/模型变化重设边框色时仍保持蓝色", () => {
	const editor = makeEditor();
	// Pi 在档位或模型变化时会执行 editor.borderColor = theme.getThinkingBorderColor(level)。
	editor.borderColor = () => "\x1b[31mred\x1b[39m";
	editor.setText("hi");
	const lines = editor.render(24);
	assert.ok(lines[0].includes("38;2;122;168;224"), "边框颜色被 Pi 覆盖了");
	assert.ok(!lines[0].includes("\x1b[31m"), "边框变成了别的颜色");
});

test("浅色主题用深一点的蓝", () => {
	const tui = { terminal: { rows: 24 }, requestRender() {} };
	const editor = new PromptEditor(
		tui as never,
		{ borderColor: (value: string) => value, selectList: {} as never },
		getKeybindings() as never,
		() => ({ fg: (_color: string, value: string) => value, appearance: "light" as const }),
	);
	editor.setText("hi");
	assert.match(editor.render(24)[0], /\x1b\[38;2;52;104;168m/);
});

test("提示符不混入提交内容，鼠标列仍和原生编辑区对齐", () => {
	const editor = makeEditor();
	editor.setText("abcd");
	editor.render(20);
	editor.handleMouse({ type: "click", button: "left", x: 3, y: 1, width: 20 } as never);
	editor.handleInput("X");
	assert.equal(editor.getText(), "aXbcd");
	let submitted: string | undefined;
	editor.onSubmit = (value) => { submitted = value; };
	editor.handleInput("\r");
	assert.equal(submitted, "aXbcd");
});

test("TUI 之外或已有替代编辑器时不安装", () => {
	let run!: (event: unknown, ctx: unknown) => void;
	registerPromptEditor({ on(_event: string, handler: typeof run) { run = handler; } } as never);
	let selected = 0;
	const api = { setEditorComponent() { selected++; }, getEditorComponent() { return undefined; } };
	run({}, { mode: "rpc" });
	run({}, { mode: "tui", ui: { ...api, getEditorComponent() { return () => {}; } } });
	assert.equal(selected, 0);
	run({}, { mode: "tui", ui: api });
	assert.equal(selected, 1);
});
