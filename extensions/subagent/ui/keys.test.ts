import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvePanelKey } from "./keys.ts";

const released = {
	"app.model.cycleForward": [],
	"app.session.togglePath": "ctrl+alt+p",
	"app.models.toggleProvider": ["ctrl+alt+p"],
};

test("Pi 默认占用 Ctrl+P，不注册其他面板快捷键", () => {
	assert.equal(resolvePanelKey(() => ({})), undefined);
	assert.equal(resolvePanelKey(() => ({ "app.model.cycleForward": [], "app.model.cycleBackward": [] })), undefined);
	for (const id of Object.keys(released)) {
		assert.equal(resolvePanelKey(() => ({ ...released, [id]: undefined })), undefined, id);
		assert.equal(resolvePanelKey(() => ({ ...released, [id]: [null] })), undefined, id);
		assert.equal(resolvePanelKey(() => ({ ...released, [id]: "no-op" })), undefined, id);
		assert.equal(resolvePanelKey(() => ({ ...released, [id]: "ctrl+p" })), undefined, id);
	}
});

test("仅在所有动作让出 Ctrl+P 时注册它，兼容旧键位名", () => {
	assert.equal(resolvePanelKey(() => released), "ctrl+p");
	assert.equal(resolvePanelKey(() => ({
		cycleModelForward: [],
		toggleSessionPath: [],
		"app.models.toggleProvider": [],
	})), "ctrl+p");
	assert.equal(resolvePanelKey(() => ({ ...released, "app.editor.external": ["CTRL+P"] })), undefined);
	assert.equal(resolvePanelKey(() => ({ ...released, "app.model.cycleForward": null, cycleModelForward: [] })), undefined);
});

test("键位文件读不出来时不注册快捷键", () => {
	assert.equal(resolvePanelKey(() => { throw new Error("unreadable"); }), undefined);
});
