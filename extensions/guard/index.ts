/**
 * Guard Extension — 边界层 + 质量闸（拦截部分）
 *
 * 判定逻辑在 ./rules.ts（纯函数、可单测），这里只负责接到 pi 的事件上。
 *
 * 设计要点：
 *   1. block 不用 terminate —— 实测 terminate: true 会让 agent 提前结束，
 *      在 print/RPC 模式下表现为"完全静默、无任何输出"（审计失败）。
 *      只 block 的话，模型会拿到 reason 并把它讲给用户，这才是可观测的行为。
 *      防重试靠 AGENTS.md 的"同一错误两次就停手"约定 + reason 里写明原因。
 *   2. 非交互模式（-p / rpc / 子代理）一律 block，不做静默放行。
 *   3. MCP / 第三方工具用官方 annotations（destructiveHint）判断，不硬编码工具名。
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { classifyBash, classifyWrite, previewCommand, type Verdict } from "./rules.ts";

type Block = { block: true; reason: string };

async function gate(ctx: ExtensionContext, verdict: Verdict, label: string): Promise<Block | undefined> {
	if (verdict.level === "block")
		return { block: true, reason: `[guard] ${verdict.reason}` };

	if (verdict.level === "confirm") {
		if (ctx.mode !== "tui" || !ctx.hasUI) return { block: true, reason: `[guard] 非交互模式拦截：${verdict.reason}` };
		const ok = await ctx.ui.confirm(`⚠️ ${verdict.reason}`, label);
		if (!ok) return { block: true, reason: `[guard] 用户拒绝：${verdict.reason}` };
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		const cwd = ctx.cwd ?? process.cwd();

		if (isToolCallEventType("bash", event)) {
			const verdict = classifyBash(event.input.command, cwd);
			return gate(ctx, verdict, previewCommand(event.input.command, verdict));
		}

		if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
			const target = String(event.input.path ?? "");
			if (!target) return undefined;
			return gate(ctx, classifyWrite(target, cwd), target);
		}

		if (event.toolName.startsWith("mcp__")) {
			const hints = pi.getAllTools().find((t) => t.name === event.toolName)?.annotations;
			if (hints?.destructiveHint === true) {
				return gate(ctx, { level: "confirm", reason: `${event.toolName} 声明为破坏性操作` }, event.toolName);
			}
		}

		return undefined;
	});
}
