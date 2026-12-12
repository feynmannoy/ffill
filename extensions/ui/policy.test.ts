import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
	BUILTIN_TOOLS,
	decide,
	EMPTY_CONFIG,
	loadConfig,
	matches,
	parseConfig,
} from "./policy.ts";

const ownRenderers = { renderCall: () => ({ render: () => [], invalidate() {} }) };

test("默认配置为空，UI 已适配的工具不需要 quiet", () => {
	assert.deepEqual(loadConfig(), EMPTY_CONFIG);
	for (const name of ["codemode", "fetch_content", "web_search", "subagent", "websearch", "websearch_search", "get_search_content", "source_check"]) {
		assert.deepEqual(decide(name, ownRenderers, EMPTY_CONFIG), { skip: false, conflict: false }, name);
	}
	assert.deepEqual(decide("codemode", ownRenderers, { skip: ["codemode"], quiet: [] }), {
		skip: true,
		conflict: false,
	});
});

test("配置文件缺失、写坏、字段类型不对：都退回默认，不抛", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "step-frames-policy-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = pathToFileURL(join(dir, "step-frames.json"));
	assert.deepEqual(loadConfig(file), EMPTY_CONFIG);
	writeFileSync(file, "{ 这不是 json");
	assert.deepEqual(loadConfig(file), EMPTY_CONFIG);
	assert.deepEqual(parseConfig(null), EMPTY_CONFIG);
	assert.deepEqual(parseConfig([1, 2]), EMPTY_CONFIG);
	assert.deepEqual(parseConfig({ skip: "web_search" }), EMPTY_CONFIG);
	assert.deepEqual(parseConfig({ skip: ["", "  ", 42] }), EMPTY_CONFIG);
	assert.deepEqual(parseConfig({ skip: [" web_search "], quiet: ["subagent"] }), {
		skip: ["web_search"],
		quiet: ["subagent"],
	});
});

test("名字匹配：全名 + 结尾星号前缀", () => {
	assert.equal(matches(["web_search"], "web_search"), true);
	assert.equal(matches(["web_search"], "websearch"), false);
	assert.equal(matches(["mcp__*"], "mcp__fixture__search"), true);
	assert.equal(matches(["mcp__*"], "web_search"), false);
	assert.equal(matches([], "web_search"), false);
});

test("decide：skip 优先，quiet 只静音 ⚠ 不改变套框", () => {
	// 默认：自带渲染器的第三方工具 → 套框 + 标 ⚠
	assert.deepEqual(decide("third_party", ownRenderers, EMPTY_CONFIG), { skip: false, conflict: true });
	// skip：整个让路
	assert.deepEqual(decide("third_party", ownRenderers, { skip: ["third_party"], quiet: [] }), {
		skip: true,
		conflict: false,
	});
	// quiet：仍然套框，只是不标
	assert.deepEqual(decide("third_party", ownRenderers, { skip: [], quiet: ["third_party"] }), {
		skip: false,
		conflict: false,
	});
	// 通配也能 skip
	assert.deepEqual(decide("mcp__fixture__search", ownRenderers, { skip: ["mcp__*"], quiet: [] }).skip, true);
});

test("decide：内置工具和没有自带渲染器的工具都不算冲突", () => {
	assert.ok(BUILTIN_TOOLS.has("bash"));
	assert.deepEqual(decide("bash", { renderCall: () => ({}) }, EMPTY_CONFIG), { skip: false, conflict: false });
	assert.deepEqual(decide("mcp__x__search", undefined, EMPTY_CONFIG), { skip: false, conflict: false });
	assert.deepEqual(decide("mcp__x__search", { parameters: {} }, EMPTY_CONFIG), {
		skip: false,
		conflict: false,
	});
});
