/**
 * 子代理运行的实时状态（只读镜像）。
 *
 * tool execute() 每拿到一批 SingleResult，就把展示需要的那部分复制进来。
 * 不介入调度、不改退出码、不影响结果内容 —— 停掉这个文件也不影响 subagent 的行为。
 *
 * 生命周期跟着扩展进程走：换会话清空，跑完的条目保留，供 Ctrl+O 面板回看。
 */

import {
	type DisplayItem,
	type SingleResult,
	type UsageStats,
	emptyUsage,
	getDisplayItems,
	isResultError,
} from "../types.ts";

export type RunStatus = "running" | "completed" | "failed";

export interface RunView {
	/** 一次工具调用内的唯一条目键：`${invocation}:${callIndex}`。 */
	key: string;
	/** 面板左栏显示的编号，从 1 开始，按出现顺序递增。 */
	number: number;
	agent: string;
	prompt: string;
	status: RunStatus;
	/** 这个子代理到目前为止的工具调用与文本，用于画卡片。 */
	items: DisplayItem[];
	usage: UsageStats;
	model?: string;
	startedAt: number;
	endedAt?: number;
	/** 交给 render.ts 画卡片用的原始结果（运行中是占位结果）。 */
	result: SingleResult;
}

function placeholder(agent: string, prompt: string, callIndex: number): SingleResult {
	return {
		callIndex,
		agent,
		agentSource: "unknown",
		prompt,
		initialContext: "empty",
		exitCode: -1,
		messages: [],
		stderr: "",
		usage: emptyUsage(),
	};
}

function statusOf(result: SingleResult): RunStatus {
	if (result.exitCode === -1) return "running";
	return isResultError(result) ? "failed" : "completed";
}

export class SubagentRuns {
	#runs: RunView[] = [];
	#listeners = new Set<() => void>();
	#invocations = 0;
	#byKey = new Map<string, RunView>();

	/** 一次 subagent 工具调用开始：calls 里的每一项都先登记成 running。 */
	begin(calls: readonly { agent: string; prompt: string }[]): number {
		const invocation = ++this.#invocations;
		for (const [callIndex, call] of calls.entries()) {
			const key = `${invocation}:${callIndex}`;
			const run: RunView = {
				key,
				number: this.#runs.length + 1,
				agent: call.agent,
				prompt: call.prompt,
				status: "running",
				items: [],
				usage: emptyUsage(),
				startedAt: Date.now(),
				result: placeholder(call.agent, call.prompt, callIndex),
			};
			this.#runs.push(run);
			this.#byKey.set(key, run);
		}
		this.#emit();
		return invocation;
	}

	/** 把 execute() 拿到的结果并回对应条目。callIndex 是 calls 数组下标。 */
	sync(invocation: number, results: readonly SingleResult[]): void {
		for (const result of results) {
			const run = this.#byKey.get(`${invocation}:${result.callIndex ?? 0}`);
			if (!run) continue;
			const status = statusOf(result);
			run.status = status;
			run.result = result;
			run.items = getDisplayItems(result.messages);
			run.usage = result.usage;
			run.model = result.model;
			if (status !== "running") run.endedAt ??= Date.now();
		}
		this.#emit();
	}

	/** 调用结束但仍有条目停在 running（提前返回、异常、被拦截）时收尾。 */
	finish(invocation: number): void {
		let changed = false;
		for (const run of this.#runs) {
			if (!run.key.startsWith(`${invocation}:`)) continue;
			if (run.status !== "running") continue;
			run.status = "failed";
			run.endedAt ??= Date.now();
			changed = true;
		}
		if (changed) this.#emit();
	}

	clear(): void {
		if (this.#runs.length === 0) return;
		this.#runs = [];
		this.#byKey.clear();
		this.#emit();
	}

	list(): readonly RunView[] {
		return this.#runs;
	}

	running(): number {
		let count = 0;
		for (const run of this.#runs) if (run.status === "running") count++;
		return count;
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	#emit(): void {
		for (const listener of this.#listeners) {
			try {
				listener();
			} catch {
				// 一个订阅者出错不该影响状态同步。
			}
		}
	}
}

/** 左栏与标题共用的状态符号。 */
export function statusGlyph(status: RunStatus, spinner: string): string {
	if (status === "running") return spinner;
	if (status === "failed") return "✗";
	return "✓";
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export function spinnerFrame(tick: number): string {
	return SPINNER[((tick % SPINNER.length) + SPINNER.length) % SPINNER.length];
}

export function formatDuration(from: number, to = Date.now()): string {
	const seconds = Math.max(0, Math.round((to - from) / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
}

/**
 * 状态栏文案。
 *
 * 跑着的时候是 `⠋ 2/3 sub`（正在跑 / 本次会话总数），全停下来是 `3 sub`。
 * 没有任何记录时返回 null，调用方据此隐藏这一段。
 */
export function subagentSegment(running: number, total: number, tick: number): string | null {
	if (total === 0) return null;
	if (running > 0) return `${spinnerFrame(tick)} ${running}/${total} sub`;
	return `${total} sub`;
}
