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

import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType, VERSION } from "@earendil-works/pi-coding-agent";
import { classifyBash, classifyWrite, previewCommand, type Verdict } from "./rules.ts";

type Block = { block: true; reason: string };

const channel = "pis:choice";
const approvalTimeout = 5 * 60_000;
const [piMajor, piMinor] = VERSION.split(".").map(Number);
const legacyPaths = piMajor < 1 || (piMajor === 1 && piMinor < 11);
const options = Object.freeze([
	Object.freeze({ id: "deny", label: "拒绝" }),
	Object.freeze({ id: "allow", label: "允许" }),
]);
type WebApproval = { toolCallId: string; detail: string; events: ExtensionAPI["events"] };

/** Keep approval text valid for pis:choice without silently hiding control characters. */
function choiceText(text: string, maxBytes: number): string {
	const safe = text.toWellFormed().replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
		char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
	if (Buffer.byteLength(safe) <= maxBytes) return safe;
	const suffix = "\n…（审批预览已截断）";
	const budget = maxBytes - Buffer.byteLength(suffix);
	let bytes = 0, end = 0;
	for (const char of safe) {
		bytes += Buffer.byteLength(char);
		if (bytes > budget) break;
		end += char.length;
	}
	return safe.slice(0, end) + suffix;
}

function confirm(ctx: ExtensionContext, title: string, label: string, web?: WebApproval): Promise<boolean> {
	if (!web) return ctx.ui.confirm(title, label);
	const signal = ctx.signal;
	if (signal?.aborted) return Promise.resolve(false);
	const id = randomUUID(), { events } = web, dialog = new AbortController();
	return new Promise(resolve => {
		let waiting = true, timer: ReturnType<typeof setTimeout> | undefined;
		const cancel = () => finish("cancelled");
		function finish(status: "selected" | "cancelled" | "expired", source?: "web" | "terminal", optionId?: string) {
			if (!waiting) return;
			waiting = false;
			clearTimeout(timer);
			signal?.removeEventListener("abort", cancel);
			off();
			events.emit(channel, { version: 1, type: "settled", id, status, source, optionId });
			dialog.abort();
			resolve(status === "selected" && optionId === "allow");
		}
		const off = events.on(channel, (raw: unknown) => {
			const event = raw as { version?: number; id?: string; type?: string; optionId?: string } | undefined;
			if (event?.version !== 1 || event.id !== id) return;
			if (event.type === "cancel") cancel();
			if (event.type === "submit" && (event.optionId === "deny" || event.optionId === "allow")) {
				finish("selected", "web", event.optionId);
			}
		});
		signal?.addEventListener("abort", cancel, { once: true });
		const choice = { id, title: choiceText(title, 512), detail: choiceText(web.detail, 8192),
			toolCallId: web.toolCallId.trim() && choiceText(web.toolCallId, 160) === web.toolCallId ? web.toolCallId : undefined, options };
		// Only a compatible bridge arms the timeout; terminal-only use stays unchanged.
		const activate = () => {
			if (waiting && !timer) {
				timer = setTimeout(() => finish("expired"), approvalTimeout);
				timer.unref();
			}
		};
		try {
			// Pi's native confirm uses this same Yes/No selector, but collapses Esc into No.
			const terminal = ctx.ui.select(`${title}\n${label}`, ["Yes", "No"], { signal: dialog.signal, blockedKind: "permission" });
			events.emit(channel, { version: 1, type: "open", choice, activate });
			void terminal.then(value => {
				if (value === "Yes" || value === "No") finish("selected", "terminal", value === "Yes" ? "allow" : "deny");
				else cancel();
			}, cancel);
		} catch { cancel(); }
	});
}

async function gate(ctx: ExtensionContext, verdict: Verdict, label: string, web?: WebApproval): Promise<Block | undefined> {
	if (verdict.level === "block")
		return { block: true, reason: `[guard] ${verdict.reason}` };

	if (verdict.level === "confirm") {
		if (ctx.mode !== "tui" || !ctx.hasUI) return { block: true, reason: `[guard] 非交互模式拦截：${verdict.reason}` };
		const ok = await confirm(ctx, `⚠️ ${verdict.reason}`, label, web);
		if (!ok) return { block: true, reason: `[guard] 用户拒绝：${verdict.reason}` };
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		const cwd = ctx.cwd ?? process.cwd();
		const check = (verdict: Verdict, label: string, detail: string) => {
			const web = verdict.level === "confirm" && process.env.PIS_WEB_SOCKET && pi.events
				? { toolCallId: event.toolCallId, detail, events: pi.events } : undefined;
			return gate(ctx, verdict, label, web);
		};

		if (isToolCallEventType("bash", event)) {
			const command = event.input.command;
			const verdict = classifyBash(command, cwd);
			return check(verdict, previewCommand(command, verdict), `工作目录：${cwd}\n\n${command}`);
		}

		if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
			const target = String(event.input.path ?? "");
			if (!target) return undefined;
			const verdict = classifyWrite(target, cwd, { legacy: legacyPaths, edit: event.toolName === "edit" });
			return check(verdict, target, `工具：${event.toolName}\n工作目录：${cwd}\n目标：${target}`);
		}

		if (event.toolName.startsWith("mcp__")) {
			const hints = pi.getAllTools().find((t) => t.name === event.toolName)?.annotations;
			if (hints?.destructiveHint === true) {
				return check({ level: "confirm", reason: `${event.toolName} 声明为破坏性操作` }, event.toolName, `工具：${event.toolName}`);
			}
		}

		return undefined;
	});
}
