/**
 * 状态栏里的 `⠋ 2/3 sub`。
 *
 * 和 ffill/ui 之间只通过 globalThis 上的两个 Symbol 通信，互相不 import：
 *   - `ffill.footer.segments.v1`：Map<id, () => string | null>，谁想加一段就往里放一个渲染函数
 *   - `ffill.footer.host.v1`：{ requestRender() }，由接管状态行的扩展挂上来
 *
 * 于是：两个扩展各自单独安装都能用 —— 没有 ui 时退回 ctx.ui.setStatus()（Pi 默认 footer 会显示），
 * 有 ui 时那一段会并进它画的状态行末尾，跟着 subagent 的灰绿色。
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type SubagentRuns, subagentSegment } from "./live.ts";

export const FOOTER_SEGMENTS = Symbol.for("ffill.footer.segments.v1");
export const FOOTER_HOST = Symbol.for("ffill.footer.host.v1");
const STATUS_KEY = "subagent";
const TICK_MS = 120;

type Segment = () => string | null;
type Registry = Map<string, Segment>;

function registry(): Registry {
	const holder = globalThis as unknown as Record<symbol, unknown>;
	let map = holder[FOOTER_SEGMENTS] as Registry | undefined;
	if (!map) {
		map = new Map();
		holder[FOOTER_SEGMENTS] = map;
	}
	return map;
}

function footerHost(): { requestRender?: () => void } | undefined {
	return (globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST] as
		| { requestRender?: () => void }
		| undefined;
}

export interface FooterStatus {
	/** 状态变化但订阅没触发时手动推一次（例如 dispose 前）。 */
	refresh(): void;
	dispose(): void;
}

export function createFooterStatus(ctx: ExtensionContext, runs: SubagentRuns): FooterStatus {
	const segments = registry();
	let tick = 0;
	let timer: NodeJS.Timeout | undefined;
	let disposed = false;
	// 只在确实发表过 setStatus 时才需要清理，别在每个转圈帧都调一次。
	let statusPosted = false;

	const text = (): string | null => {
		return subagentSegment(runs.running(), runs.list().length, tick);
	};

	const clearStatus = (): void => {
		if (!statusPosted) return;
		ctx.ui.setStatus(STATUS_KEY, undefined);
		statusPosted = false;
	};

	const paint = (): void => {
		if (disposed) return;
		const value = text();
		if (value === null) segments.delete(STATUS_KEY);
		// 约定是放渲染函数：ui 每次重绘都会重新取值，动画才跟着走。
		else segments.set(STATUS_KEY, text);

		const host = footerHost();
		// ui 接管了状态行：只请求重绘，别在它的 footer 里再叠一份同名状态。
		if (host?.requestRender) {
			host.requestRender();
			clearStatus();
			return;
		}
		if (value === null) {
			clearStatus();
			return;
		}
		ctx.ui.setStatus(STATUS_KEY, value);
		statusPosted = true;
	};

	const syncTimer = (): void => {
		const working = runs.running() > 0;
		if (working && !timer) {
			timer = setInterval(() => {
				tick++;
				paint();
			}, TICK_MS);
			timer.unref?.();
		} else if (!working && timer) {
			clearInterval(timer);
			timer = undefined;
		}
	};

	const unsubscribe = runs.subscribe(() => {
		tick++;
		syncTimer();
		paint();
	});

	syncTimer();
	paint();

	return {
		refresh() {
			paint();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			unsubscribe();
			if (timer) clearInterval(timer);
			timer = undefined;
			segments.delete(STATUS_KEY);
			clearStatus();
			footerHost()?.requestRender?.();
		},
	};
}
