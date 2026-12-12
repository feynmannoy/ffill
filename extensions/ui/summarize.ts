/**
 * 把工具调用翻译成框的标题与正文。
 *
 * 纯函数，不依赖 pi 运行时，因此可以单测。
 */

export type StepStatus = "running" | "success" | "error";

export interface StepOutcome {
	brief: string;
	body: string[];
}

/** 正文最多保留这么多行，避免一个 100MB 的 bash 输出把整屏撑满。 */
const MAX_BODY_LINES = 400;

function asString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function firstNonEmpty(lines: readonly string[]): string {
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed) return trimmed;
	}
	return "";
}

/** 展开时最多显示这么多行命令，其余折成一行计数。 */
const MAX_COMMAND_LINES = 12;
/** 一段压到这么长就够了，再多也只是挤掉后面的段。 */
const SEGMENT_CHARS = 24;
/** 每段最多再带几个参数：再多就只剩参数、看不到程序名了。 */
const MAX_ARGS = 2;
/** 超过这个长度就不是"短参数"了，进标题只会把程序名淹掉。 */
const ARG_CHARS = 12;
/** 首行的 `# Intent: …` 或普通注释。 */
const INTENT_COMMENT = /^\s*#\s*(\S.*)$/;
/** 框头只显示注释正文，兼容现用的 Intent 和旧的意图标签。 */
const INTENT_LABEL = /^(?:Intent(?:ion)?\s*[:：]\s*|意图(?:\s*[:：]\s*|\s+))/;
// Consume quoted text and escapes before looking for a heredoc (not a here-string).
const HEREDOC_SYNTAX = /\\.|"(?:\\.|[^"\\])*"|'[^']*'|(?<!<)<<(-?)[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/g;

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** 标题用的轻量扫描：只识别引号和转义，不求值或执行 shell。 */
function splitOutsideQuotes(text: string, delimiter: RegExp): string[] {
	const parts: string[] = [];
	let start = 0;
	let quote = "";
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === "\\" && quote !== "'") {
			i++;
		} else if (quote) {
			if (ch === quote) quote = "";
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else {
			delimiter.lastIndex = i;
			const match = delimiter.exec(text);
			if (!match) continue;
			parts.push(text.slice(start, i));
			start = delimiter.lastIndex;
			i = start - 1;
		}
	}
	parts.push(text.slice(start));
	return parts;
}

/**
 * 能不能进标题：短的、不带路径的才算参数。
 * 路径 / URL / 长正则 / KEY=VALUE / 重定向这些一出现就整定不进了。
 */
function shortArg(token: string): boolean {
	if (token.length === 0 || token.length > ARG_CHARS) return false;
	if (/[/\\~$]/.test(token)) return false;
	if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) return false;
	if (/^[<>]|^\d?>&|^\d?>/.test(token)) return false;
	return true;
}

/**
 * 单段：程序名 + 最多两个短参数；碰到第一个长参数就停（不跳过拼贴）。
 * 绝对路径 / 文件名 / 正则比程序名长好几倍，进标题只会把能读的挤没。
 */
function compactSegment(segment: string): string {
	const withoutMarkers = segment.replace(HEREDOC_SYNTAX, (text, stripTabs) => stripTabs === undefined ? text : " ");
	const heredoc = withoutMarkers !== segment;
	const tokens = splitOutsideQuotes(withoutMarkers, /\s+/y).filter(Boolean);
	while (tokens.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();

	const program = tokens[0] ?? "";
	const kept: string[] = [];
	for (const token of tokens.slice(1)) {
		if (kept.length === MAX_ARGS || !shortArg(token)) break;
		kept.push(token);
	}

	const head = clip([program, ...kept].join(" ").trim(), SEGMENT_CHARS);
	return heredoc ? `${head} ⟨heredoc⟩` : head;
}

/** 保留标记所在的命令行，依次跳过正文和结束标记，再继续扫描。 */
function withoutHeredocBodies(command: string): string {
	const lines = command.split("\n");
	const kept: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		kept.push(line);
		if (line.trimStart().startsWith("#")) continue;
		for (const [, stripTabs, , delimiter] of line.matchAll(HEREDOC_SYNTAX)) {
			if (delimiter === undefined) continue;
			while (++i < lines.length) {
				const candidate = stripTabs ? lines[i].replace(/^\t+/, "") : lines[i];
				if (candidate === delimiter) break;
			}
		}
	}
	return kept.join("\n");
}

/**
 * bash 标题：先看首行有没有 `# Intent: …` 注释，没有就把命令拆成段压成
 * `cd /x · npm run verify · grep -E "…"`，最多三段。
 */
export function commandSummary(full: string): string {
	const lines = full.replace(/\r\n?/g, "\n").split("\n");
	// 允许首个非空行（某些模型会先吐一个空行）。
	const firstNonBlank = lines.findIndex((line) => line.trim() !== "");
	const firstLine = firstNonBlank === -1 ? -1 : firstNonBlank;
	const comment = firstLine >= 0 && lines.length > 1 ? INTENT_COMMENT.exec(lines[firstLine]) : null;
	const text = comment ? comment[1].trim().replace(INTENT_LABEL, "") : "";
	if (text) return clip(text, 120);

	// 只剩 `# Intent:` 这种空标签时，注释行本身不进命令摘要。
	const command = (comment ? lines.slice(firstLine + 1) : lines).join("\n");
	// 纯注释段不是命令（`# 说明`），别让它占一格。
	const segments = splitOutsideQuotes(withoutHeredocBodies(command), /&&|\|\||[|;\n]/y)
		.map((segment) => segment.trim())
		.filter((segment) => segment && !segment.startsWith("#"));
	if (segments.length === 0) return "bash";

	const shown = segments.slice(0, 3).map(compactSegment);
	if (segments.length > 3) shown.push(`+${segments.length - 3}`);
	return shown.join(" · ");
}

/** Pi supplies nested call args as a possibly truncated JSON preview. Never guess missing source. */
export function codemodeBashSummary(args: string): string {
	let parsed: { command?: unknown } | null;
	try {
		parsed = JSON.parse(args);
	} catch {
		return args;
	}
	return typeof parsed?.command === "string" && parsed.command.trim()
		? `· ${commandSummary(parsed.command)}`
		: args;
}

/** 展开态要显示的完整命令。 */
export function commandLines(command: string): string[] {
	const lines = command.replace(/\r\n/g, "\n").replace(/\r/g, "").replace(/\t/g, "  ").split("\n");
	if (lines.length <= MAX_COMMAND_LINES) return lines;
	return [...lines.slice(0, MAX_COMMAND_LINES), `… (+${lines.length - MAX_COMMAND_LINES} lines)`];
}

/** 展开态要显示的完整命令；非 bash 工具没有。 */
export function commandFor(toolName: string, args: unknown): string[] | undefined {
	if (toolName !== "bash") return undefined;
	const command = asString((args as Record<string, unknown> | undefined)?.command);
	return command ? commandLines(command) : undefined;
}

/** 路径只留最后一段：绝对路径太长，而人认的是文件名。 */
function basename(path: string): string {
	const trimmed = path.trim().replace(/[\\/]+$/, "");
	if (!trimmed) return "";
	const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return index === -1 ? trimmed : trimmed.slice(index + 1);
}

/** 只识别 read 的 SKILL.md；用路径中的父目录作为 Skill 名。 */
export function skillReadName(toolName: string, args: unknown): string | undefined {
	if (toolName !== "read") return undefined;
	const path = asString((args as Record<string, unknown> | undefined)?.path).trim();
	const parent = path.match(/(?:^|[\\/])([^\\/]+)[\\/]+SKILL\.md$/)?.[1];
	return parent === "." || parent === ".." || parent === "~" ? undefined : parent;
}

/** 标题：bash 说人话（意图注释 → 程序名 + 短参数），其余工具是 `工具名 + 文件名`。
 *
 * 非 bash 工具的参数往往就是一条绝对路径——只取最后一段，
 * 这样 `read ~/dictation/AGENTS.md` 就是 `read AGENTS.md`，目录再长也不占地方。
 */
export function stepTitle(toolName: string, args: unknown): string {
	if (toolName === "subagent") {
		const calls = (args as { calls?: unknown } | undefined)?.calls;
		const roles = Array.isArray(calls)
			? [...new Set(calls.map((call) => (call as { agent?: unknown })?.agent).filter((name): name is string => typeof name === "string" && name.length > 0))]
			: [];
		if (roles.length === 0) return "subagent";
		const shown = roles.length <= 2 ? roles.join(", ") : `${roles.slice(0, 2).join(", ")} +${roles.length - 2}`;
		return `subagent ${shown}`;
	}

	if (toolName === "bash") {
		const command = asString((args as Record<string, unknown> | undefined)?.command);
		return commandSummary(command) || "bash";
	}

	const target = basename(asString((args as Record<string, unknown> | undefined)?.path));
	return target ? `${toolName} ${target}` : toolName || "tool";
}

/** 耗时徽标：亚秒用毫秒，其余保留一位小数。 */
export function formatDuration(durationMs: number | undefined): string | undefined {
	if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return undefined;
	if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
	return `${(durationMs / 1000).toFixed(1)}s`;
}

function resultText(result: { content?: Array<{ type?: string; text?: string }> } | undefined): string {
	if (!result?.content) return "";
	const parts: string[] = [];
	for (const block of result.content) {
		if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("\n");
}

/** 文件类工具的首行是文件内容，摘要应该报行数而不是内容。 */
const LINE_COUNT_TOOLS = new Set(["read", "write", "edit"]);

/** 结果 → 折叠摘要 + 展开正文。状态由调用方从渲染上下文取（结果槽里没有 isError）。 */
export function summarizeOutcome(result: {
	content?: Array<{ type?: string; text?: string }>;
} | undefined, toolName?: string): StepOutcome {
	// \r 会把光标拉回行首，\t 会打乱列宽——框内必须先清掉，否则会画坏整屏。
	const lines = resultText(result)
		.replace(/\r\n/g, "\n")
		.replace(/\r/g, "")
		.replace(/\t/g, "  ")
		.split("\n");

	let body = lines;
	if (lines.length > MAX_BODY_LINES) {
		body = [...lines.slice(0, MAX_BODY_LINES), `… (+${lines.length - MAX_BODY_LINES} more lines)`];
	}

	const head = firstNonEmpty(lines);
	const nonEmpty = lines.filter((line) => line.trim()).length;
	if (nonEmpty === 0) return { brief: "(no output)", body };

	if (toolName && LINE_COUNT_TOOLS.has(toolName)) {
		return { brief: `${nonEmpty} lines`, body };
	}

	const brief = nonEmpty > 1 ? `${head}  (+${nonEmpty - 1})` : head;

	return { brief, body };
}
