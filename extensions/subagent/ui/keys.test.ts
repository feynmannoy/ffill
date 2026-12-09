import assert from "node:assert/strict";
import { test } from "node:test";
import { PANEL_KEY_CANDIDATES, formatKey, resolvePanelKey } from "./keys.ts";

const bindings = (value: Record<string, string | string[] | undefined>) => () => value;

test("默认用 alt+s，从不碰 ctrl+o", () => {
	assert.deepEqual(resolvePanelKey(bindings({})), { key: "alt+s" });
	assert.deepEqual(resolvePanelKey(bindings({ "app.tools.expand": [] })), { key: "alt+s" });
	assert.equal(PANEL_KEY_CANDIDATES.includes("ctrl+o" as never), false);
});

test("候选键被占用时继续往后找", () => {
	assert.deepEqual(resolvePanelKey(bindings({ "app.x": "alt+s" })), { key: "alt+p" });
	assert.deepEqual(resolvePanelKey(bindings({ "app.x": "alt+s", "app.y": ["alt+p"] })), { key: "ctrl+alt+s" });
	assert.deepEqual(
		resolvePanelKey(bindings({ "app.x": PANEL_KEY_CANDIDATES.slice(0, 3).join(",").split(",") })),
		{ key: "f9" },
	);
});

test("全部被占用时退回第一个候选，不抛错", () => {
	assert.deepEqual(resolvePanelKey(bindings({ "app.x": [...PANEL_KEY_CANDIDATES] })), { key: "alt+s" });
});

test("大小写不影响占用判断", () => {
	assert.deepEqual(resolvePanelKey(bindings({ "app.x": "ALT+S" })), { key: "alt+p" });
});

test("键位文件读不出来时用默认键", () => {
	assert.deepEqual(
		resolvePanelKey(() => {
			throw new Error("unreadable");
		}),
		{ key: "alt+s" },
	);
});

test("提示文案把按键格式化成首字母大写", () => {
	assert.equal(formatKey("alt+s"), "Alt+S");
	assert.equal(formatKey("ctrl+shift+o"), "Ctrl+Shift+O");
	assert.equal(formatKey("f9"), "F9");
});
