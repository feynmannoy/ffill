import assert from "node:assert/strict";
import { resolve } from "node:path";
import { EventEmitter } from "node:events";
import { test, type TestContext } from "node:test";
import { createWriteToolDefinition, type ToolCallEvent } from "@earendil-works/pi-coding-agent";
import guard from "./index.ts";

function guardHandler(events?: unknown) {
	let handler!: (event: ToolCallEvent, ctx: unknown) => Promise<{ block: boolean; reason: string } | undefined>;
	guard({
		events,
		on(_event: unknown, fn: typeof handler) { handler = fn; },
		getAllTools: () => [{ name: "mcp__test__change", annotations: { destructiveHint: true } }],
	} as never);
	return handler;
}

test("Guard 在 RPC 拦截需确认的写入和 MCP 调用，不弹窗", async () => {
	const handler = guardHandler();
	const rpc = {
		mode: "rpc", hasUI: true, cwd: process.cwd(),
		ui: { confirm: () => assert.fail("RPC must not open a confirmation dialog") },
	};
	const events: ToolCallEvent[] = [
		{ type: "tool_call", toolName: "write", toolCallId: "1", input: { path: ".env", content: "" } },
		{ type: "tool_call", toolName: "mcp__test__change", toolCallId: "2", input: {} },
	];
	for (const event of events) assert.equal((await handler(event, rpc))?.block, true);
});

const push = (command = "git push origin main"): ToolCallEvent => ({
	type: "tool_call", toolName: "bash", toolCallId: "tool-1", input: { command },
});

function approvalFixture(t: TestContext) {
	const emitter = new EventEmitter();
	const events = {
		emit: (channel: string, data: unknown) => { emitter.emit(channel, data); },
		on: (channel: string, fn: (...args: unknown[]) => void) => { emitter.on(channel, fn); return () => emitter.off(channel, fn); },
	};
	const frames: any[] = [];
	emitter.on("pis:choice", (event) => frames.push(event));
	const run = new AbortController();
	let answer!: (value: boolean | undefined) => void;
	let dialog: AbortSignal | undefined;
	const terminal = (signal?: AbortSignal) => new Promise<boolean | undefined>(resolve => {
		answer = resolve;
		dialog = signal;
		dialog?.addEventListener("abort", () => resolve(undefined), { once: true });
	});
	const ctx = { mode: "tui", hasUI: true, cwd: process.cwd(), signal: run.signal, ui: {
		confirm: () => terminal(),
		select: async (_title: string, _options: string[], opts?: { signal?: AbortSignal }) => {
			const value = await terminal(opts?.signal);
			return value === undefined ? undefined : value ? "Yes" : "No";
		},
	} };
	const previous = process.env.PIS_WEB_SOCKET;
	t.after(() => {
		if (previous === undefined) delete process.env.PIS_WEB_SOCKET;
		else process.env.PIS_WEB_SOCKET = previous;
	});
	process.env.PIS_WEB_SOCKET = "/unused-test-socket";
	return { ctx, frames, run, events, emit: (data: unknown) => events.emit("pis:choice", data),
		answer: (value?: boolean) => answer(value), dialog: () => dialog, listeners: () => emitter.listenerCount("pis:choice") };
}

test("网页允许只结算一次，并取消同一个终端提示", async t => {
	const f = approvalFixture(t), handler = guardHandler(f.events);
	const result = handler(push(), f.ctx);
	const open = f.frames[0], { id } = open.choice;
	assert.equal(open.type, "open");
	assert.equal(open.choice.toolCallId, "tool-1");
	assert.ok(open.choice.detail.endsWith("\n\ngit push origin main"));
	assert.deepEqual(open.choice.options.map((option: { id: string }) => option.id), ["deny", "allow"]);
	open.activate();
	for (const packet of [{ id: "old" }, { optionId: "unknown" }, { version: 2 }]) {
		f.emit({ version: 1, type: "submit", id, optionId: "allow", ...packet });
		assert.equal(f.dialog()?.aborted, false);
	}
	f.emit({ version: 1, type: "submit", id, optionId: "allow" });
	f.emit({ version: 1, type: "submit", id, optionId: "deny" });
	assert.equal(f.dialog()?.aborted, true);
	assert.equal(await result, undefined);
	assert.deepEqual(f.frames.filter(event => event.type === "settled"), [
		{ version: 1, type: "settled", id, status: "selected", source: "web", optionId: "allow" },
	]);
	assert.equal(f.listeners(), 1);
});

test("终端先答、网页拒绝、桥接取消、Pi 停止和审批超时均不会放行", async t => {
	const f = approvalFixture(t), handler = guardHandler(f.events);
	for (const outcome of ["terminal", "esc", "deny", "cancel", "expired", "aborted"]) {
		const result = handler(push(), f.ctx);
		const { choice: { id }, activate } = f.frames.at(-1);
		if (outcome === "terminal") f.answer(false);
		if (outcome === "esc") f.answer();
		if (outcome === "deny") f.emit({ version: 1, type: "submit", id, optionId: "deny" });
		if (outcome === "cancel") f.emit({ version: 1, type: "cancel", id });
		if (outcome === "aborted") f.run.abort();
		if (outcome === "expired") {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			activate(); t.mock.timers.tick(5 * 60_000); t.mock.timers.reset();
		}
		assert.equal((await result)?.block, true);
		const final = f.frames.at(-1);
		assert.equal(final.type, "settled");
		assert.equal(final.status, outcome === "terminal" || outcome === "deny" ? "selected" : outcome === "expired" ? "expired" : "cancelled");
		f.emit({ version: 1, type: "submit", id, optionId: "allow" });
		assert.equal(f.listeners(), 1);
	}
});

test("不依赖 pis；组合命令仍只在终端确认，强推仍阻止", async t => {
	const f = approvalFixture(t);
	delete process.env.PIS_WEB_SOCKET;
	const handler = guardHandler(f.events);
	const standalone = handler(push(), f.ctx);
	assert.equal(f.dialog(), undefined);
	assert.deepEqual(f.frames, []);
	f.answer(true);
	assert.equal(await standalone, undefined);
	process.env.PIS_WEB_SOCKET = "/unused-test-socket";
	const old = guardHandler()(push(), f.ctx);
	assert.equal(f.dialog(), undefined);
	f.answer(true);
	assert.equal(await old, undefined);
	const compound = handler(push("git push origin main && printf '%s' later"), f.ctx);
	assert.equal(f.dialog(), undefined);
	f.answer(false);
	assert.equal((await compound)?.block, true);
	assert.equal((await handler(push("git push --force origin main"), f.ctx))?.block, true);
	assert.deepEqual(f.frames, []);
});

test("Guard 的 write/edit 路径与 Pi 内置写入工具一致", async () => {
	const cwd = process.cwd();
	const input = { path: "@sample\u2009dir/.env", content: "" };
	let destination: string | undefined;
	const write = createWriteToolDefinition(cwd, { operations: {
		mkdir: async () => {},
		writeFile: async (path) => { destination = path; },
	} });
	await write.execute("1", input, new AbortController().signal, undefined, {} as never);
	assert.equal(destination, resolve(cwd, "sample dir", ".env"));

	const handler = guardHandler();
	const rpc = { mode: "rpc", hasUI: false, cwd };
	const events: ToolCallEvent[] = [
		{ type: "tool_call", toolName: "write", toolCallId: "1", input },
		{ type: "tool_call", toolName: "edit", toolCallId: "2", input: { path: input.path, edits: [{ oldText: "a", newText: "b" }] } },
	];
	for (const event of events) {
		const verdict = await handler(event, rpc);
		assert.equal(verdict?.block, true);
		assert.ok(verdict.reason.endsWith(`敏感路径：${destination}`));
	}
});
