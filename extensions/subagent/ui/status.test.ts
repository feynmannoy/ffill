import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { SubagentRuns } from "./live.ts";
import { FOOTER_HOST, FOOTER_SEGMENTS, createFooterStatus } from "./status.ts";

function fakeContext() {
	const statuses: (string | undefined)[] = [];
	const ctx = {
		ui: {
			setStatus(_key: string, value: string | undefined) {
				statuses.push(value);
			},
		},
	} as unknown as ExtensionContext;
	return { ctx, statuses };
}

function registry(): Map<string, () => string | null> {
	const holder = globalThis as unknown as Record<symbol, unknown>;
	const existing = holder[FOOTER_SEGMENTS] as Map<string, () => string | null> | undefined;
	if (existing) return existing;
	const map = new Map<string, () => string | null>();
	holder[FOOTER_SEGMENTS] = map;
	return map;
}

function result(callIndex: number) {
	return {
		callIndex, agent: "explore", agentSource: "user", prompt: "x", initialContext: "empty",
		exitCode: 0, messages: [{ role: "assistant", content: [{ type: "text", text: "done" }] }],
		stderr: "", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
		sawAgentEnd: true, stopReason: "stop",
	} as never;
}

test("没有 ui 时退回 setStatus，文案随运行数变化", () => {
	const { ctx, statuses } = fakeContext();
	const runs = new SubagentRuns();
	const status = createFooterStatus(ctx, runs);
	try {
		assert.equal(statuses.at(-1), undefined, "没有记录时清空状态");
		runs.begin([{ agent: "explore", prompt: "a" }]);
		assert.match(statuses.at(-1) ?? "", /^\S+ 1\/1 sub$/);
		runs.sync(1, [result(0)]);
		assert.equal(statuses.at(-1), "1 sub");
		runs.clear();
		assert.equal(statuses.at(-1), undefined);
	} finally {
		status.dispose();
	}
});

test("有 ui 接管状态行时只投递段 + 请求重绘，不重复 setStatus", () => {
	const { ctx, statuses } = fakeContext();
	let renders = 0;
	const host = { requestRender: () => renders++ };
	(globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST] = host;
	const segments = registry();
	const runs = new SubagentRuns();
	const status = createFooterStatus(ctx, runs);
	try {
		runs.begin([{ agent: "explore", prompt: "a" }]);
		const segment = segments.get("subagent");
		assert.equal(typeof segment, "function");
		assert.match(segment?.() ?? "", /^\S+ 1\/1 sub$/);
		assert.ok(renders > 0, "状态变化要触发 ui 重绘");
		assert.equal(statuses.at(-1), undefined, "ui 在场时不往 footer 叠同名状态");
	} finally {
		status.dispose();
		delete (globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST];
		segments.delete("subagent");
	}
});

test("dispose 后移除段并停止重绘", () => {
	const { ctx } = fakeContext();
	let renders = 0;
	(globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST] = { requestRender: () => renders++ };
	const segments = registry();
	const runs = new SubagentRuns();
	const status = createFooterStatus(ctx, runs);
	runs.begin([{ agent: "explore", prompt: "a" }]);
	status.dispose();
	const after = renders;
	assert.equal(segments.get("subagent"), undefined);
	runs.sync(1, [result(0)]);
	assert.equal(renders, after, "退订后不再触发重绘");
	delete (globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST];
	segments.delete("subagent");
});
