import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import { test, type TestContext } from "node:test";
import { createEditToolDefinition, createWriteToolDefinition, VERSION, type ToolCallEvent } from "@earendil-works/pi-coding-agent";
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

test("不依赖 pis；没有桥接时仍使用原来的终端确认", async t => {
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
	assert.deepEqual(f.frames, []);
});

test("所有 Guard 确认都能在网页审批；直接拦截和非交互调用不弹窗", async t => {
	const f = approvalFixture(t), handler = guardHandler(f.events);
	const write: ToolCallEvent = { type: "tool_call", toolName: "write", toolCallId: "write-1", input: { path: ".env", content: "private-payload" } };
	const cases: [ToolCallEvent, string][] = [
		[push("git reset --hard HEAD"), "git reset --hard HEAD"],
		[push("git push origin main && printf '%s' later"), "git push origin main && printf '%s' later"],
		[write, "目标：.env"],
		[{ type: "tool_call", toolName: "edit", toolCallId: "edit-1", input: { path: ".git/config", edits: [{ oldText: "a", newText: "private-payload" }] } }, "目标：.git/config"],
		[{ type: "tool_call", toolName: "mcp__test__change", toolCallId: "mcp-1", input: { data: "private-payload" } }, "工具：mcp__test__change"],
	];
	for (const [event, detail] of cases) {
		const result = handler(event, f.ctx);
		const open = f.frames.at(-1);
		assert.equal(open?.type, "open");
		assert.equal(open.choice.toolCallId, event.toolCallId);
		assert.ok(open.choice.detail.endsWith(detail));
		assert.ok(!open.choice.detail.includes("private-payload"));
		f.emit({ version: 1, type: "submit", id: open.choice.id, optionId: "allow" });
		assert.equal(await result, undefined);
		assert.equal(f.dialog()?.aborted, true);
	}
	const frameCount = f.frames.length;
	assert.equal((await handler(push("git push --force origin main"), f.ctx))?.block, true);
	assert.equal((await handler(push("git push && git push --force"), f.ctx))?.block, true);
	assert.equal(await handler(push("git status"), f.ctx), undefined);
	for (const [event] of cases) {
		assert.equal((await handler(event, { ...f.ctx, mode: "rpc" }))?.block, true);
	}
	assert.equal(f.frames.length, frameCount);
});

test("网页审批预览显式转义控制字符，并按 UTF-8 字节截断", async t => {
	const f = approvalFixture(t), handler = guardHandler(f.events);
	const text = "\u202e" + "界😀".repeat(2200);
	const pending = handler(push(`git push origin main && printf '%s' '${text}' ${"x".repeat(9000)}`), f.ctx);
	const { choice } = f.frames.at(-1);
	assert.ok(choice.detail.includes("\\u202e"));
	assert.ok(!choice.detail.includes("\u202e"));
	assert.ok(choice.detail.endsWith("（审批预览已截断）"));
	assert.ok(choice.detail.isWellFormed());
	assert.ok(Buffer.byteLength(choice.detail) <= 8192);
	f.answer(false);
	assert.equal((await pending)?.block, true);
});

const [major, minor] = VERSION.split(".").map(Number);
const literalPaths = major > 1 || (major === 1 && minor >= 11);

test("Guard 的 write 路径与 Pi 内置工具一致", async () => {
	const cwd = process.cwd();
	const input = { path: "@sample\u2009dir/.env", content: "" };
	let destination: string | undefined;
	const write = createWriteToolDefinition(cwd, { operations: {
		mkdir: async () => {},
		writeFile: async (path) => { destination = path; },
	} });
	await write.execute("1", input, new AbortController().signal, undefined, {} as never);
	assert.equal(destination, resolve(cwd, literalPaths ? input.path : "sample dir/.env"));

	const handler = guardHandler();
	const rpc = { mode: "rpc", hasUI: false, cwd };
	const verdict = await handler({ type: "tool_call", toolName: "write", toolCallId: "1", input }, rpc);
	assert.equal(verdict?.block, true);
	assert.ok(verdict.reason.endsWith(`敏感路径：${destination}`));
});

test("Guard 的 edit 与新版 Pi 一样优先原名，再匹配文件 URL 的空格变体", { skip: !literalPaths }, async t => {
	const cwd = await mkdtemp(join(tmpdir(), "guard-edit-path-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const literal = join(cwd, "@sample\u2009dir", ".env"), fallback = join(cwd, "@sample dir", ".env");
	for (const folder of ["@sample\u2009dir", "@sample dir"]) await mkdir(join(cwd, folder));
	for (const path of [literal, fallback]) await writeFile(path, "before");
	const input = { path: pathToFileURL(literal).href, edits: [{ oldText: "before", newText: "after" }] };
	const handler = guardHandler(), edit = createEditToolDefinition(cwd);
	const event: ToolCallEvent = { type: "tool_call", toolName: "edit", toolCallId: "1", input };
	for (const path of [literal, fallback]) {
		const verdict = await handler(event, { mode: "rpc", hasUI: false, cwd });
		assert.equal(verdict?.block, true);
		assert.ok(verdict.reason.endsWith(`敏感路径：${path}`));
		await edit.execute("1", input, new AbortController().signal, undefined, {} as never);
		assert.equal(await readFile(path, "utf8"), "after");
		if (path === literal) await rm(literal);
	}
});
