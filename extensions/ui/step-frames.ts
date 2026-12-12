/**
 * Step Frames — 把每次工具调用画成一个圆角框。
 *
 * 只走渲染层：不注册工具、不发消息、不改 system prompt，模型看到的内容与原生完全一致。
 *   常用工具使用单色框，以工具名区分类型，以转圈、勾、叉区分状态。
 *   折叠 = 只留标题 + 一行摘要；展开 = 完整输出。
 *   单击任意行切换折叠；键盘走 pi 自带的 Ctrl+O。
 *
 * 思维链只有"框头 + 左侧竖线"，不做折叠（折叠仍用 pi 原生：单击 thinking 或 Ctrl+T）。
 * 想要原样思维链：STEP_FRAMES_NO_THINKING=1
 */

import type { ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { StepFrame, type FrameState } from "./frame.ts";
import { decide, loadConfig } from "./policy.ts";
import { codemodeBashSummary, commandFor, formatDuration, skillReadName, stepTitle, summarizeOutcome } from "./summarize.ts";

/** 行内共享状态里用来标记"已初始化"的私有字段。 */
const INITIALIZED = "__stepFrame";
const toolGroups = new Map<string, NonNullable<FrameState["toolLabel"]>["group"]>([
	["read", "lookup"], ["fetch_content", "lookup"], ["web_search", "lookup"],
	["websearch", "lookup"], ["websearch_search", "lookup"], ["get_search_content", "lookup"], ["source_check", "lookup"],
	["write", "change"], ["edit", "change"], ["bash", "execute"], ["codemode", "execute"],
]);

/** subagent 扩展把"打开面板的键"放在这个 Symbol 上，框头顺带提示一下。 */
const SUBAGENT_PANEL_HINT = Symbol.for("ffill.subagent.panel.v1");

function panelHint(): string {
	const value = (globalThis as unknown as Record<symbol, unknown>)[SUBAGENT_PANEL_HINT];
	return typeof value === "string" ? value : "";
}

type RowState = FrameState & { [INITIALIZED]?: true };
type RenderCall = NonNullable<ToolRenderers["renderCall"]>;

function rowState(ctx: Parameters<RenderCall>[2], toolName: string, args: unknown): FrameState {
	const state = ctx.state as RowState;
	if (!state[INITIALIZED]) {
		state[INITIALIZED] = true;
		state.status = "running";
		state.brief = "running…";
		state.body = [];
	}

	// 参数会流式到达，标题和样式每次重算；折叠覆盖和结果状态保留。
	const skillName = skillReadName(toolName, args);
	const group = toolGroups.get(toolName);
	state.toolLabel = group ? { name: toolName, group } : undefined;
	const summary = skillName ? `read skill: ${skillName}` : stepTitle(toolName, args);
	const baseTitle = toolName === "bash" && !/^bash(?:\s|$)/.test(summary) ? `bash ${summary}` : summary;
	const hint = toolName === "subagent" ? panelHint() : "";
	state.tone = toolName === "subagent" ? "subagent" : undefined;
	state.title = hint ? `${baseTitle} · ${hint}` : baseTitle;
	state.command = commandFor(toolName, args);
	if (state.codemode && state.hostExpanded !== ctx.expanded) {
		state.codemode.scriptExpanded = undefined;
		state.codemode.resultExpanded = undefined;
	}
	state.hostExpanded = ctx.expanded === true;
	state.invalidate = ctx.invalidate;
	state.badge = toolName === "codemode" ? undefined : formatDuration(ctx.durationMs);
	return state;
}

export function registerStepFrames(pi: ExtensionAPI) {
	// 只在加载时读一次：渲染热路径里不碰文件。
	const config = loadConfig();
	const running = new Set<FrameState>();
	let animation: ReturnType<typeof setInterval> | undefined;
	const stop = () => {
		clearInterval(animation);
		animation = undefined;
		running.clear();
	};
	pi.on("agent_end", stop);
	pi.on("session_shutdown", stop);

	// One clock for concurrent calls; no redraws after the last call finishes.
	const animate = (state: FrameState, partial: boolean) => {
		if (!state.toolLabel) return;
		if (!partial) {
			running.delete(state);
			if (!running.size) stop();
			return;
		}
		running.add(state);
		animation ??= setInterval(() => {
			for (const row of running) {
				row.spinnerTick = (row.spinnerTick ?? 0) + 1;
				row.invalidate();
			}
		}, 100).unref();
	};

	pi.registerToolRenderer((_toolName, next) => {
		const base = next();
		const { skip, conflict } = decide(_toolName, base, config);
		// skip：把这步整个交回它自己的渲染器（自带交互卡片的工具值得这么干）。
		if (skip) return base;
		if (_toolName === "codemode") {
			const renderCall = base?.renderCall;
			const renderResult = base?.renderResult;
			if (!renderCall || !renderResult || base?.renderShell === "self") return base;
			return {
				renderShell: "self",
				renderCall(args, theme, ctx) {
					const state = rowState(ctx, _toolName, args);
					animate(state, ctx.isPartial === true);
					const lastComponent = ctx.lastComponent instanceof StepFrame ? ctx.lastComponent.nativeContent : undefined;
					state.codemode ??= {};
					// The wrapper owns the script preview; let Pi handle highlighting and wrapping.
					const content = renderCall(args, theme, { ...ctx, lastComponent, expanded: true });
					return new StepFrame(state, theme, "head", ctx.outputPad ?? 1, content);
				},
				renderResult(result, options, theme, ctx) {
					const state = rowState(ctx, _toolName, ctx.args);
					animate(state, ctx.isPartial === true);
					const lastComponent = ctx.lastComponent instanceof StepFrame ? ctx.lastComponent.nativeContent : undefined;
					const expanded = state.codemode?.resultExpanded ?? options.expanded;
					const details = result.details as { calls?: Array<{ name?: string; args?: string }> } | undefined;
					const presentation = !expanded && Array.isArray(details?.calls) ? {
						...result,
						details: {
							...details,
							calls: details.calls.map((call) => call?.name === "bash" && typeof call.args === "string"
								? { ...call, args: codemodeBashSummary(call.args) }
								: call),
						},
					} : result;
					const content = renderResult(presentation, { ...options, expanded }, theme, { ...ctx, lastComponent, expanded });
					state.status = ctx.isPartial ? "running" : ctx.isError ? "error" : "success";
					state.tailReady = true;
					return new StepFrame(state, theme, "tail", ctx.outputPad ?? 1, content);
				},
			};
		}
		return {
			...(base ?? {}),
			// self shell：不要 pi 的底色和 padding，框由我们自己画。
			renderShell: "self",
			renderCall(args, theme, ctx) {
				const state = rowState(ctx, _toolName, args);
				animate(state, ctx.isPartial === true);
				state.conflict = conflict;
				return new StepFrame(state, theme, "head", ctx.outputPad ?? 1);
			},
			renderResult(result, options, theme, ctx) {
				const state = rowState(ctx, _toolName, ctx.args);
				animate(state, ctx.isPartial === true);
				state.conflict = conflict;
				const outcome = summarizeOutcome(result, _toolName);
				// 结果槽只拿到 { content, details }，isError 只在渲染上下文里。
				// 关键：跑动期间的增量结果永远是 isError:false，不能据此判成功。
				state.status = ctx.isPartial === true ? "running" : ctx.isError === true ? "error" : "success";
				// 增量阶段还没有任何输出时，别写成"没有输出"。
				state.brief = ctx.isPartial && outcome.brief === "(no output)" ? "running…" : outcome.brief;
				state.body = outcome.body;
				// 结果槽的组件已经建出来了，head 不用再自己把框合上。
				state.tailReady = true;
				state.hostExpanded = options.expanded === true;
				return new StepFrame(state, theme, "tail", ctx.outputPad ?? 1);
			},
		};
	});

	if (process.env.STEP_FRAMES_NO_THINKING === "1") return;

	// 思维链没有可插拔的渲染钩子，只能改它喂给 markdown 的文本：
	// 加一条框头，再用引用块拿到 pi 自带的 "│ " 左边线。
	pi.registerMarkdownTransformer((markdown, info) => {
		if (info.messageType !== "assistant-thinking") return markdown;
		const body = markdown
			.replace(/\r\n/g, "\n")
			.split("\n")
			.map((line) => (line.trim() ? `> ${line}` : ">"))
			.join("\n");
		return `╭─ 💭 thinking ─\n\n${body}\n\n╰─`;
	});
}
