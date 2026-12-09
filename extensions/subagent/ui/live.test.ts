import assert from "node:assert/strict";
import { test } from "node:test";
import {
	SubagentRuns,
	formatDuration,
	spinnerFrame,
	subagentSegment,
} from "./live.ts";

function result(overrides: Record<string, unknown> = {}) {
	return {
		callIndex: 0,
		agent: "explore",
		agentSource: "user",
		prompt: "看看目录",
		initialContext: "empty",
		exitCode: 0,
		messages: [{ role: "assistant", content: [{ type: "text", text: "done" }] }],
		stderr: "",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
		sawAgentEnd: true,
		stopReason: "stop",
		...overrides,
	} as never;
}

test("begin 按 calls 顺序登记运行中条目并编号", () => {
	const runs = new SubagentRuns();
	const invocation = runs.begin([
		{ agent: "explore", prompt: "a" },
		{ agent: "reviewer", prompt: "b" },
	]);
	assert.equal(invocation, 1);
	assert.deepEqual(runs.list().map((run) => [run.number, run.agent, run.status]), [
		[1, "explore", "running"],
		[2, "reviewer", "running"],
	]);
	assert.equal(runs.running(), 2);
});

test("sync 用 callIndex 并回结果，并区分完成与失败", () => {
	const runs = new SubagentRuns();
	runs.begin([{ agent: "explore", prompt: "a" }, { agent: "reviewer", prompt: "b" }]);
	runs.sync(1, [
		result({
			callIndex: 0,
			messages: [{ role: "assistant", content: [{ type: "text", text: "done" }, { type: "toolCall", name: "read", arguments: { path: "x" } }] }],
			usage: { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, cost: 0.01, contextTokens: 1500, turns: 1 },
			model: "deepseek/deepseek-flash",
		}),
		result({ callIndex: 1, agent: "reviewer", exitCode: 1, processError: true, errorMessage: "boom" }),
	]);
	const [first, second] = runs.list();
	assert.equal(first.status, "completed");
	assert.equal(first.items.length, 2);
	assert.equal(first.usage.input, 1200);
	assert.equal(first.model, "deepseek/deepseek-flash");
	assert.ok(first.endedAt);
	assert.equal(second.status, "failed");
	assert.equal(runs.running(), 0);
});

test("finish 收尾仍在跑（提前返回或被拦截）的条目", () => {
	const runs = new SubagentRuns();
	runs.begin([{ agent: "explore", prompt: "a" }]);
	runs.finish(1);
	assert.equal(runs.list()[0].status, "failed");
	runs.finish(2);
	assert.equal(runs.list()[0].status, "failed", "别的 invocation 不该动到这一条");
});

test("clear 清空，订阅在变化时触发且可退订", () => {
	const runs = new SubagentRuns();
	let changes = 0;
	const off = runs.subscribe(() => changes++);
	runs.begin([{ agent: "explore", prompt: "a" }]);
	assert.equal(changes, 1);
	runs.sync(1, [result()]);
	assert.equal(changes, 2);
	off();
	runs.clear();
	assert.equal(changes, 2);
	assert.deepEqual(runs.list(), []);
});

test("订阅者抛错不影响状态同步", () => {
	const runs = new SubagentRuns();
	runs.subscribe(() => {
		throw new Error("listener failed");
	});
	assert.doesNotThrow(() => runs.begin([{ agent: "explore", prompt: "a" }]));
	assert.equal(runs.list().length, 1);
});

test("状态栏文案：无记录隐藏、运行中带转圈、结束后只留总数", () => {
	assert.equal(subagentSegment(0, 0, 0), null);
	assert.equal(subagentSegment(0, 3, 0), "3 sub");
	assert.equal(subagentSegment(2, 3, 0), `${spinnerFrame(0)} 2/3 sub`);
	assert.equal(subagentSegment(1, 1, 1), `${spinnerFrame(1)} 1/1 sub`);
});

test("转圈帧循环且不越界", () => {
	const seen = new Set<string>();
	for (let tick = 0; tick < 40; tick++) {
		const frame = spinnerFrame(tick);
		assert.equal([...frame].length, 1);
		seen.add(frame);
	}
	assert.equal(seen.size, 10);
	assert.equal(spinnerFrame(-1), spinnerFrame(9));
});

test("耗时格式化按秒/分切换", () => {
	assert.equal(formatDuration(0, 900), "1s");
	assert.equal(formatDuration(0, 59_400), "59s");
	assert.equal(formatDuration(0, 65_000), "1m05s");
	assert.equal(formatDuration(0, 0), "0s");
});
