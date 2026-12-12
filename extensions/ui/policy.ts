/**
 * 策略层：哪些工具套框、哪些不标 ⚠。
 *
 * 读扩展目录中的 `step-frames.json`：
 *
 * ```json
 * { "skip": ["web_search", "mcp__*"], "quiet": ["another-tool"] }
 * ```
 *
 * - `skip`  ：这个工具连框都不套，交回它自己的渲染器 —— 适合自带交互卡片的重 UI 扩展
 * - `quiet` ：照套框，但框头不标 ⚠ —— 适合"我知道在覆盖，别老提醒我"
 *
 * 名字支持结尾的 `*` 通配（`mcp__*`）。
 */

import { readFileSync } from "node:fs";

export interface StepFramesConfig {
	readonly skip: readonly string[];
	readonly quiet: readonly string[];
}

export const EMPTY_CONFIG: StepFramesConfig = { skip: [], quiet: [] };

/** pi 自己的内置工具：它们的渲染器就是 pi 默认渲染，抢过来不叫冲突。
 * `powershell` 在 Windows 上是内置工具，虽然 1.6 还没给它专用渲染器，也先算进来。
 */
export const BUILTIN_TOOLS: ReadonlySet<string> = new Set([
	"bash",
	"read",
	"write",
	"edit",
	"grep",
	"find",
	"ls",
	"powershell",
]);

/** UI 已知并主动适配的工具，不需要在 quiet 里重复配置。 */
const SUPPORTED_TOOLS = new Set([
	"fetch_content", "web_search", "subagent", "codemode",
	"websearch", "websearch_search", "get_search_content", "source_check",
]);

function namesOf(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value
		.filter((item): item is string => typeof item === "string")
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

/** 容错解析：写错了就当没配——一个配置文件不该把整个 TUI 带下去。 */
export function parseConfig(raw: unknown): StepFramesConfig {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return EMPTY_CONFIG;
	const record = raw as Record<string, unknown>;
	return { skip: namesOf(record.skip), quiet: namesOf(record.quiet) };
}

export function loadConfig(file = new URL("./step-frames.json", import.meta.url)): StepFramesConfig {
	try {
		return parseConfig(JSON.parse(readFileSync(file, "utf8")));
	} catch {
		// 文件不存在（最常见）或 JSON 写坏：都退回默认，不抛、不喊。
		return EMPTY_CONFIG;
	}
}

/** `mcp__*` 按前缀匹配，其它按全名。 */
export function matches(patterns: readonly string[], toolName: string): boolean {
	return patterns.some((pattern) =>
		pattern.endsWith("*") ? toolName.startsWith(pattern.slice(0, -1)) : pattern === toolName,
	);
}

/** 这个工具自己（或另一个扩展）已经定义了渲染器吗？有就说明我们的框会把它顶掉。 */
function drawsItself(base: Record<string, unknown> | undefined): boolean {
	return typeof base?.renderCall === "function" || typeof base?.renderResult === "function";
}

export interface Verdict {
	/** 整个让路：不套框，用工具原来的渲染器。 */
	skip: boolean;
	/** 照套框，但原渲染器被顶掉了，框头要标 ⚠。 */
	conflict: boolean;
}

export function decide(
	toolName: string,
	base: Record<string, unknown> | undefined,
	config: StepFramesConfig,
): Verdict {
	if (matches(config.skip, toolName)) return { skip: true, conflict: false };
	const conflict =
		!BUILTIN_TOOLS.has(toolName) && !SUPPORTED_TOOLS.has(toolName) &&
		drawsItself(base) && !matches(config.quiet, toolName);
	return { skip: false, conflict };
}
