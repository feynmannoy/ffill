import assert from "node:assert/strict";
import { test } from "node:test";
import { PANEL_KEY_CANDIDATES, formatKey, resolvePanelKey } from "./keys.ts";

const bindings = (value: Record<string, string | string[] | undefined>) => () => value;

test("默认用 alt+p，不注册 alt+s 或 ctrl+o", () => {
	assert.deepEqual(resolvePanelKey(bindings({})), { key: "alt+p" });
	assert.deepEqual(resolvePanelKey(bindings({ "app.tools.expand": [] })), { key: "alt+p" });
	assert.equal(PANEL_KEY_CANDIDATES.includes("alt+s" as never), false);
	assert.equal(PANEL_KEY_CANDIDATES.includes("ctrl+o" as never), false);
});

test("仅在正反向模型循环都禁用且 Ctrl+P 空闲时使用 Ctrl+P", () => {
	const forwardDisabled = { "app.model.cycleForward": [] };
	const cyclingDisabled = { ...forwardDisabled, "app.model.cycleBackward": [] };
	assert.deepEqual(resolvePanelKey(bindings(forwardDisabled)), { key: "alt+p" });
	assert.deepEqual(resolvePanelKey(bindings(cyclingDisabled)), { key: "ctrl+p" });
	assert.deepEqual(resolvePanelKey(bindings({ ...cyclingDisabled, "app.editor.external": "CTRL+P" })), { key: "alt+p" });
});

test("候选键被占用时继续往后找", () => {
	assert.deepEqual(resolvePanelKey(bindings({ "app.x": "alt+p" })), { key: "ctrl+alt+s" });
	assert.deepEqual(resolvePanelKey(bindings({ "app.x": ["alt+p", "ctrl+alt+s"] })), { key: "f9" });
});

test("全部被占用时退回第一个候选，不抛错", () => {
	assert.deepEqual(resolvePanelKey(bindings({ "app.x": [...PANEL_KEY_CANDIDATES] })), { key: "alt+p" });
});

test("大小写不影响占用判断", () => {
	assert.deepEqual(resolvePanelKey(bindings({ "app.x": "ALT+P" })), { key: "ctrl+alt+s" });
});

test("键位文件读不出来时用默认键", () => {
	assert.deepEqual(
		resolvePanelKey(() => {
			throw new Error("unreadable");
		}),
		{ key: "alt+p" },
	);
});

test("提示文案把按键格式化成首字母大写", () => {
	assert.equal(formatKey("alt+p"), "Alt+P");
	assert.equal(formatKey("ctrl+shift+o"), "Ctrl+Shift+O");
	assert.equal(formatKey("f9"), "F9");
});
