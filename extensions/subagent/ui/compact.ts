/**
 * 主会话里的 subagent 只留一行：调用一行、结果一行。
 *
 * 完整卡片搬进子代理面板（ui/panel.ts）。这样对话流不会被一次派活撑开十几行，
 * 但"跑了什么、成不成、花了多少"仍然一眼可见。
 */

import { Text } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { SingleResult, SubagentDetails } from "../types.ts";

function tokens(count: number): string {
	if (count < 1000) return String(count);
	if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
	return `${(count / 1_000_000).toFixed(1)}M`;
}

function callNames(args: unknown): string[] {
	const calls = (args as { calls?: unknown } | undefined)?.calls;
	if (!Array.isArray(calls)) return [];
	const names: string[] = [];
	for (const call of calls) {
		const agent = (call as { agent?: unknown })?.agent;
		if (typeof agent === "string" && agent) names.push(agent);
	}
	return names;
}

/** 调用态：`▸ subagent · explore, reviewer`。 */
export function renderCompactCall(args: unknown, theme: Theme): Text {
	const names = callNames(args);
	const suffix = names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} +${names.length - 3}`;
	const text = `${theme.fg("toolTitle", theme.bold("subagent"))}${suffix ? theme.fg("accent", ` · ${suffix}`) : ""}`;
	return new Text(theme.fg("muted", "▸ ") + text, 0, 0);
}

function toolCalls(results: readonly SingleResult[]): number {
	let count = 0;
	for (const result of results) {
		for (const message of result.messages) {
			if (message.role !== "assistant") continue;
			for (const part of message.content) if (part.type === "toolCall") count++;
		}
	}
	return count;
}

function summarize(results: readonly SingleResult[]): { done: number; failed: number; usage: string; calls: number } {
	let failed = 0;
	let calls = 0;
	let input = 0;
	let output = 0;
	let cost = 0;
	for (const result of results) {
		if (result.exitCode !== -1 && (result.exitCode !== 0 || result.processError)) failed++;
		calls += toolCalls([result]);
		input += result.usage.input;
		output += result.usage.output;
		cost += result.usage.cost;
	}
	const parts: string[] = [];
	if (input) parts.push(`↑${tokens(input)}`);
	if (output) parts.push(`↓${tokens(output)}`);
	if (cost) parts.push(`$${cost.toFixed(4)}`);
	return { done: results.length - failed, failed, usage: parts.join(" "), calls };
}

/** 结果态：`✓ 2/2 · 9 calls · ↑12k ↓1.2k · Ctrl+P panel`。 */
export function renderCompactResult(result: unknown, theme: Theme, panelKey?: string): Text {
	const details = (result as { details?: Partial<SubagentDetails> } | undefined)?.details;
	const results = details?.results ?? [];
	if (results.length === 0) {
		const failed = details?.failed === true;
		return new Text(theme.fg(failed ? "error" : "muted", failed ? "✗ subagent did not start" : "subagent: no runs"), 0, 0);
	}
	const { done, failed, usage, calls } = summarize(results);
	const allDone = failed === 0;
	const icon = allDone ? theme.fg("success", "✓") : theme.fg("error", "✗");
	const counts = `${done}/${results.length}`;
	const extras = [usage, calls > 0 ? `${calls} calls` : ""].filter(Boolean).join(" · ");
	const hint = panelKey ? theme.fg("dim", ` · ${panelKey} panel`) : "";
	return new Text(
		icon + theme.fg("muted", " subagent ") + theme.fg(allDone ? "success" : "error", counts) +
			(extras ? theme.fg("muted", ` · ${extras}`) : "") + hint,
		0,
		0,
	);
}

/** 面板之外用：跑完后给一段纯文本摘要（非 TUI 模式用）。 */
export function plainRunLines(results: readonly SingleResult[]): string[] {
	return results.map((result) => `${result.agent} [${result.exitCode === 0 ? "completed" : `exit ${result.exitCode}`}]`);
}
