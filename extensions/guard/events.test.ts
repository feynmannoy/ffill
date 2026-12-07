import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { createWriteToolDefinition, type ToolCallEvent } from "@earendil-works/pi-coding-agent";
import guard from "./index.ts";

function guardHandler() {
	let handler!: (event: ToolCallEvent, ctx: unknown) => Promise<{ block: boolean; reason: string } | undefined>;
	guard({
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
