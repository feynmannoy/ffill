import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { plainRunLines, renderCompactCall, renderCompactResult } from "./compact.ts";

const theme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

function lines(component: { render(width: number): readonly string[] }, width = 120): string {
	return stripVTControlCharacters(component.render(width).join("\n")).trimEnd();
}

function result(overrides: Record<string, unknown> = {}) {
	return {
		callIndex: 0,
		agent: "explore",
		agentSource: "user",
		prompt: "看目录",
		initialContext: "empty",
		exitCode: 0,
		messages: [{ role: "assistant", content: [{ type: "text", text: "done" }] }],
		stderr: "",
		usage: { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, cost: 0.01, contextTokens: 1500, turns: 1 },
		...overrides,
	} as never;
}

test("调用态只留一行，并截断过长的角色列表", () => {
	assert.match(lines(renderCompactCall({ calls: [{ agent: "explore" }] }, theme)), /^▸ subagent · explore$/);
	const many = renderCompactCall(
		{ calls: [{ agent: "a" }, { agent: "b" }, { agent: "c" }, { agent: "d" }] },
		theme,
	);
	assert.match(lines(many), /· a, b, c \+1$/);
	assert.match(lines(renderCompactCall({}, theme)), /^▸ subagent$/);
});

test("结果态显示完成数、用量和面板快捷键提示", () => {
	const text = lines(renderCompactResult({ details: { kind: "pi-subagent", projectAgentsDir: null, results: [result(), result({ callIndex: 1 })] } }, theme, "Ctrl+P"));
	assert.match(text, /^✓ subagent 2\/2/);
	assert.match(text, /↑2\.4k ↓600 \$0\.0200/);
	assert.match(text, /Ctrl\+P panel$/);
	assert.doesNotMatch(lines(renderCompactResult({ details: { results: [result()] } }, theme)), /panel/);
});

test("失败结果用叉号，且不把未启动当成成功", () => {
	const failed = lines(renderCompactResult({
		details: { kind: "pi-subagent", projectAgentsDir: null, results: [result({ processError: true, exitCode: 1 })], failed: true },
	}, theme, "Alt+S"));
	assert.match(failed, /^✗ subagent 0\/1/);
	const none = lines(renderCompactResult({ details: { kind: "pi-subagent", projectAgentsDir: null, results: [], failed: true } }, theme));
	assert.match(none, /did not start/);
	assert.match(lines(renderCompactResult({}, theme)), /no runs/);
});

test("非 TUI 摘要按退出码列出条目", () => {
	assert.deepEqual(plainRunLines([result(), result({ agent: "reviewer", exitCode: 1 })]), [
		"explore [completed]",
		"reviewer [exit 1]",
	]);
});
