import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { CURSOR_MARKER, getKeybindings, visibleWidth } from "@earendil-works/pi-tui";
import { PromptEditor, registerPromptEditor } from "./editor.ts";

function makeEditor() {
	const tui = { terminal: { rows: 24 }, requestRender() {} };
	const editorTheme = { borderColor: (text: string) => text, selectList: {} as never };
	return new PromptEditor(tui as never, editorTheme, getKeybindings() as never, () => ({
		fg: (_color, text) => `\x1b[37m${text}\x1b[39m`,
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
