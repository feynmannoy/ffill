import { homedir } from "node:os";
import { basename, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI, ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { rgbColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { type GitStatus, watchGitStatus } from "./git-status.ts";
import { attachStartupResources } from "./startup-resources.ts";

interface StatusLineState {
	cwd: string;
	git?: GitStatus;
	model?: string;
	thinkingLevel?: ExtensionContext["thinkingLevel"];
	context?: ReturnType<ExtensionContext["getContextUsage"]>;
	cacheRead?: number;
}

const compactTokens = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const statusPalette = {
	dark: {
		path: rgbColor(209, 182, 149), model: rgbColor(141, 187, 235),
		untracked: rgbColor(199, 158, 105), ahead: rgbColor(178, 190, 200),
		segment: rgbColor(122, 170, 146),
	},
	light: {
		path: rgbColor(118, 88, 56), model: rgbColor(36, 89, 143),
		untracked: rgbColor(135, 90, 40), ahead: rgbColor(98, 111, 123),
		segment: rgbColor(74, 118, 97),
	},
};
const CACHE_LABEL = "cache in: ";
const CACHE_DIVIDER = " · ";

/**
 * 其它扩展往状态行尾部加短段的约定（与调用方只共享 Symbol，不互相 import）：
 *   `ffill.footer.segments.v1` → Map<id, () => string | null>
 *   `ffill.footer.host.v1`     → { requestRender() }
 * 没人注册段时，这条状态行与以前完全一样。
 */
export const FOOTER_SEGMENTS = Symbol.for("ffill.footer.segments.v1");
export const FOOTER_HOST = Symbol.for("ffill.footer.host.v1");

type SegmentRegistry = Map<string, () => string | null>;

function collectSegments(): string[] {
	const registry = (globalThis as unknown as Record<symbol, unknown>)[FOOTER_SEGMENTS] as SegmentRegistry | undefined;
	if (!registry) return [];
	const segments: string[] = [];
	for (const render of registry.values()) {
		try {
			const value = render();
			if (value) segments.push(value);
		} catch {
			// 一个段的渲染函数出错不该把整条状态行搞没。
		}
	}
	return segments;
}

function formatTokens(tokens: number | null | undefined): string {
	return tokens != null && Number.isFinite(tokens) && tokens >= 0 ? compactTokens.format(tokens).replace(/K$/, "k") : "—";
}

/** Cache reads belong to the last successful reply on the active session branch. */
export function createCacheReader(session: ExtensionContext["sessionManager"]): () => number | undefined {
	let leafId: ReturnType<typeof session.getLeafId> = null;
	let cache: number | undefined;
	return () => {
		const current = session.getLeafId();
		if (current === leafId) return cache;
		leafId = current;
		cache = undefined;
		let entry = session.getLeafEntry();
		while (entry) {
			if (entry.type === "message" && entry.message.role === "assistant") {
				const { usage, stopReason } = entry.message;
				if (usage && stopReason !== "error" && stopReason !== "aborted") {
					cache = usage.cacheRead;
					break;
				}
			}
			entry = entry.parentId ? session.getEntry(entry.parentId) : undefined;
		}
		return cache;
	};
}

type DetailColor = ThemeColor | ReturnType<typeof rgbColor>;

function gitDetails(git: GitStatus | undefined, palette: (typeof statusPalette)["dark"], branchColor: ThemeColor): [string, DetailColor][] {
	if (!git) return [];
	const counts: [number, string, DetailColor][] = [
		[git.conflicts, "!", "error"], [git.staged, "+", "success"],
		[git.modified, "~", branchColor], [git.untracked, "?", palette.untracked],
		[git.ahead, "↑", palette.ahead], [git.behind, "↓", "warning"],
	];
	return counts.filter(([count]) => count > 0).map(([count, label, color]) => [`${label}${count}`, color]);
}

/** 外部文本只占一行，也不能给 TUI 注入终端控制序列。 */
function singleLine(text: string): string {
	return stripVTControlCharacters(text).replace(/[\p{Cc}\u2028\u2029]/gu, " ").replace(/ +/g, " ").trim();
}

function displayPath(cwd: string, home: string): string {
	if (cwd === home) return "~";
	return cwd.startsWith(home + sep) ? `~${cwd.slice(home.length)}` : cwd;
}

export function renderStatusLine(
	width: number,
	theme: Pick<Theme, "fg" | "style" | "appearance">,
	state: StatusLineState,
	plain = false,
	home = homedir(),
	/** 其它扩展投递的短段（如 `⠋ 2/3 sub`），接在状态行最右。 */
	segments: readonly string[] = [],
): string[] {
	if (width <= 0) return [];

	const palette = statusPalette[theme.appearance];
	const divider = plain ? " | " : "  ";
	const gap = 2;
	let path = singleLine(displayPath(state.cwd, home));
	const branchName = singleLine(state.git?.branch ?? "");
	let branch = branchName ? `${plain ? "git:" : "⎇ "}${branchName}` : "";
	const gitColor = state.git?.conflicts ? "error" : state.git?.modified || state.git?.staged || state.git?.untracked ? "warning" : "success";
	let details = branch ? gitDetails(state.git, palette, gitColor) : [];
	let model = singleLine(state.model ?? "") || "no model";
	const level = state.thinkingLevel;
	let thinking = state.model && level ? ` (${level === "medium" ? "med" : level === "minimal" ? "min" : level})` : "";
	const percent = state.context?.percent;
	const percentText = percent == null || !Number.isFinite(percent) ? "—" : `${Math.max(0, percent).toFixed(1)}%`;
	const tokens = state.context?.tokens;
	const window = formatTokens(state.context?.contextWindow);
	let usageLabel = "ctx ";
	let usageCounts = window === "—" ? "" : `${formatTokens(tokens)}/${window}`;
	const usagePercent = () => usageCounts ? (percentText === "—" ? "" : ` (${percentText})`) : percentText;
	const usageText = () => usageLabel + usageCounts + usagePercent();
	const cacheRead = formatTokens(state.cacheRead);
	let showCache = cacheRead !== "—";
	// 外部段（例如 `⠋ 2/3 sub`）总是最右；宽度不够时先牺牲 cache 段。
	const segmentParts = segments.map((segment) => singleLine(segment)).filter(Boolean);
	// 与 `cache in:` 保持同一种点分隔，Powerline 分隔符只在原生段之间用。
	const segmentJoiner = plain ? " | " : CACHE_DIVIDER;
	const segmentText = segmentParts.join(segmentJoiner);
	const segmentWidth = segmentText ? visibleWidth(segmentJoiner) + visibleWidth(segmentText) : 0;
	const used = () => {
		const git = [branch, ...details.map(([text]) => text)].filter(Boolean).join(" ");
		const left = [path, git].filter(Boolean).join(divider);
		const right = [model + thinking, usageText()].join(divider) + (showCache ? CACHE_DIVIDER + CACHE_LABEL + cacheRead : "");
		return (left ? visibleWidth(left) + gap : 0) + visibleWidth(right) + segmentWidth;
	};
	if (used() > width) details = [];
	if (used() > width) showCache = false;
	if (used() > width) branch = "";
	if (used() > width) path = singleLine(basename(path)) || path;
	if (used() > width) usageCounts = "";
	if (used() > width) thinking = "";
	if (used() > width && percentText !== "—") usageLabel = "";

	if (used() > width) {
		const usageWidth = visibleWidth(divider + usageText());
		const budget = width - usageWidth - gap;
		if (budget >= 8) {
			const pathWidth = Math.min(visibleWidth(path), Math.floor(budget / 2));
			path = truncateToWidth(path, pathWidth);
			model = truncateToWidth(model, budget - visibleWidth(path));
		} else {
			path = "";
			const modelWidth = width - usageWidth;
			model = modelWidth >= 3 ? truncateToWidth(model, modelWidth) : "";
		}
	}

	const styledDivider = theme.fg("dim", divider);
	const percentColor = percentText === "—" ? "muted" : (percent ?? 0) > 80 ? "error" : (tokens ?? 0) > 150_000 ? "warning" : "muted";
	const git = branch && [theme.fg(gitColor, branch), ...details.map(([text, color]) => theme.style(text, { fg: color }))].join(" ");
	const left = [path && theme.style(path, { fg: palette.path }), git].filter(Boolean).join(styledDivider);
	const pct = usagePercent();
	const usage = (usageLabel && theme.fg("muted", usageLabel)) + (usageCounts && theme.fg("text", usageCounts)) + (pct && theme.fg(percentColor, pct));
	const styledModel = model && theme.style(model, { fg: palette.model }) + (thinking && theme.fg("muted", thinking));
	const styledCache = showCache ? theme.fg("dim", CACHE_DIVIDER) + theme.fg("muted", CACHE_LABEL) + theme.fg("text", cacheRead) : "";
	const styledSegments = segmentParts.length > 0
		? segmentParts.map((segment) => theme.style(segment, { fg: palette.segment })).join(theme.fg("dim", segmentJoiner))
		: "";
	const right = [styledModel, usage].filter(Boolean).join(styledDivider) + styledCache +
		(styledSegments ? theme.fg("dim", segmentJoiner) + styledSegments : "");
	const padding = left ? " ".repeat(Math.max(gap, width - visibleWidth(left) - visibleWidth(right))) : "";
	return [truncateToWidth(left + padding + right, width)];
}

export function renderExtensionStatuses(width: number, theme: Pick<Theme, "fg">, values: Iterable<string>): string[] {
	const statuses = Array.from(values, singleLine).filter(Boolean);
	return width > 0 && statuses.length ? [truncateToWidth(theme.fg("muted", statuses.join(" · ")), width)] : [];
}

export function registerFooter(pi: ExtensionAPI) {
	let stopGit: (() => void) | undefined;
	pi.on("session_shutdown", () => {
		stopGit?.();
		stopGit = undefined;
	});
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const plain = process.env.PI_UI_PLAIN_FOOTER === "1";
		const home = homedir();
		ctx.ui.setWidget("ui.status-line", (tui, theme) => {
			const readCache = createCacheReader(ctx.sessionManager);
			let git: GitStatus | undefined;
			stopGit?.();
			const stop = watchGitStatus(ctx.cwd, (status) => {
				git = status;
				tui.requestRender();
			});
			stopGit = stop;
			// 把重绘入口交给其它扩展：它们只负责发数据，位置和颜色归这里管。
			const host = { requestRender: () => tui.requestRender() };
			(globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST] = host;
			return {
				dispose: () => {
					stop();
					const current = (globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST];
					if (current === host) delete (globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST];
				},
				invalidate() {},
				render: (width) => renderStatusLine(width, theme, {
					cwd: ctx.cwd, git, model: ctx.model?.id, thinkingLevel: ctx.thinkingLevel,
					context: ctx.getContextUsage(), cacheRead: readCache(),
				}, plain, home, collectSegments()),
			};
		}, { placement: "aboveEditor" });
		// 用现有 TUI 工厂的生命周期挂载启动布局，不占用其它扩展的 header 槽。
		// 底部只保留其它扩展通过 setStatus() 发布的状态，避免重复显示主状态行。
		ctx.ui.setFooter((tui, theme, data) => ({
			dispose: attachStartupResources(tui, theme),
			invalidate() {},
			render: (width) => renderExtensionStatuses(width, theme, data.getExtensionStatuses().values()),
		}));
	});
}
