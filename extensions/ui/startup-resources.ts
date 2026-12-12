import { stripVTControlCharacters } from "node:util";
import { VERSION, type Theme } from "@earendil-works/pi-coding-agent";
import { getKeybindings, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

const sections = ["Context", "Skills", "Prompts", "Extensions"] as const;
type Section = typeof sections[number];
export type StartupResources = Partial<Record<Section, string[]>>;
type StartupTheme = Pick<Theme, "fg">;

// Braille portrait from Neovim's 5-alpha.lua. Trim only the extra cell
// on the right of row 3 so the edge lines up, without resampling the art.
const portrait = [
	"⣇⣿⠘⣿⣿⣿⡿⡿⣟⣟⢟⢟⢝⠵⡝⣿⡿⢂⣼⣿⣷⣌⠩⡫⡻⣝⠹⢿⣿⣷",
	"⡆⣿⣆⠱⣝⡵⣝⢅⠙⣿⢕⢕⢕⢕⢝⣥⢒⠅⣿⣿⣿⡿⣳⣌⠪⡪⣡⢑⢝⣇",
	"⡆⣿⣿⣦⠹⣳⣳⣕⢅⠈⢗⢕⢕⢕⢕⢕⢈⢆⠟⠋⠉⠁⠉⠉⠁⠈⠼⢐⢕⢕",
	"⡗⢰⣶⣶⣦⣝⢝⢕⢕⠅⡆⢕⢕⢕⢕⢕⣴⠏⣠⡶⠛⡉⡉⡛⢶⣦⡀⠐⣕⢕",
	"⡝⡄⢻⢟⣿⣿⣷⣕⣕⣅⣿⣔⣕⣵⣵⣿⣿⢠⣿⢠⣮⡈⣌⠨⠅⠹⣷⡀⢱⢕",
	"⡝⡵⠟⠈⢀⣀⣀⡀⠉⢿⣿⣿⣿⣿⣿⣿⣿⣼⣿⢈⡋⠴⢿⡟⣡⡇⣿⡇⡀⢕",
	"⡝⠁⣠⣾⠟⡉⡉⡉⠻⣦⣻⣿⣿⣿⣿⣿⣿⣿⣿⣧⠸⣿⣦⣥⣿⡇⡿⣰⢗⢄",
	"⠁⢰⣿⡏⣴⣌⠈⣌⠡⠈⢻⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣬⣉⣉⣁⣄⢖⢕⢕⢕",
	"⡀⢻⣿⡇⢙⠁⠴⢿⡟⣡⡆⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣷⣵⣵⣿",
	"⡻⣄⣻⣿⣌⠘⢿⣷⣥⣿⠇⣿⣿⣿⣿⣿⣿⠛⠻⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿",
	"⣷⢄⠻⣿⣟⠿⠦⠍⠉⣡⣾⣿⣿⣿⣿⣿⣿⢸⣿⣦⠙⣿⣿⣿⣿⣿⣿⣿⣿⠟",
	"⡕⡑⣑⣈⣻⢗⢟⢞⢝⣻⣿⣿⣿⣿⣿⣿⣿⠸⣿⠿⠃⣿⣿⣿⣿⣿⣿⡿⠁⣠",
	"⡝⡵⡈⢟⢕⢕⢕⢕⣵⣿⣿⣿⣿⣿⣿⣿⣿⣿⣶⣶⣿⣿⣿⣿⣿⠿⠋⣀⣈⠙",
	"⡝⡵⡕⡀⠑⠳⠿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠿⠛⢉⡠⡲⡫⡪⡪⡣",
];
const portraitWidth = Math.max(...portrait.map(visibleWidth));
const gap = 4;
const resourceGap = 2;
const manySkillsThreshold = 12;

function center(text: string, width: number): string {
	const line = truncateToWidth(text, width);
	return " ".repeat(Math.max(0, Math.floor((width - visibleWidth(line)) / 2))) + line;
}

// Fill a column down to its row allowance before starting the next one.
// A zero allowance asks for the densest layout that keeps all names intact.
function bulletList(items: readonly string[], width: number, theme: StartupTheme, rowLimit: number, grid = true): string[] {
	const inset = width >= 12 ? "  " : "";
	const listWidth = width - inset.length;
	const bullet = listWidth >= 4 ? "• " : "";
	const single = items.flatMap((item) => wrapTextWithAnsi(item, listWidth - bullet.length)
		.map((line, i) => inset + theme.fg("muted", (i ? " ".repeat(bullet.length) : bullet) + line)));
	if (!grid || single.length <= rowLimit || items.length < 2) return single;
	const labels = items.map((item) => ({ text: bullet + item, width: visibleWidth(bullet + item) }));
	let widest = 0;
	let narrowest = Infinity;
	for (const { width } of labels) {
		widest = Math.max(widest, width);
		narrowest = Math.min(narrowest, width);
	}
	// Every multi-column layout must leave room for at least one other label.
	if (widest + narrowest + 2 > listWidth) return single;
	const pack = (height: number) => {
		const count = Math.ceil(labels.length / height);
		const widths = Array<number>(count).fill(0);
		for (const [i, label] of labels.entries()) {
			const col = Math.floor(i / height);
			widths[col] = Math.max(widths[col], label.width);
		}
		const spacing = Math.min(5, Math.floor((listWidth - widths.reduce((sum, w) => sum + w, 0)) / (count - 1)));
		if (spacing < 2) return;
		return Array.from({ length: height }, (_, row) => {
			const cells = widths.map((w, col) => {
				const label = labels[col * height + row];
				return label ? label.text + " ".repeat(w - label.width) : "";
			});
			return inset + theme.fg("muted", cells.join(" ".repeat(spacing)).trimEnd());
		});
	};
	const shortest = Math.ceil(labels.length / 3);
	const tallest = Math.min(labels.length - 1, Math.floor(rowLimit));
	for (let height = tallest; height >= shortest; height--) {
		const rows = pack(height);
		if (rows) return rows;
	}
	for (let height = Math.max(shortest, tallest + 1); height < labels.length; height++) {
		const rows = pack(height);
		if (rows) return rows;
	}
	return single;
}

// Package entries stack under their name so a group reads top-down instead of
// turning into one long wrapped run. Hanging indent keeps wrapped entries
// aligned past the dash.
function entryList(items: readonly string[], width: number, theme: StartupTheme): string[] {
	const inset = width >= 12 ? "    " : "";
	const listWidth = Math.max(1, width - inset.length);
	const marker = listWidth >= 4 ? "– " : "";
	return items.flatMap((item) => wrapTextWithAnsi(item, Math.max(1, listWidth - marker.length))
		.map((line, i) => inset + theme.fg("muted", (i ? " ".repeat(marker.length) : marker) + line)));
}

function isSourcePath(item: string): boolean {
	return /^(?:[A-Za-z]:)?[\\/]|^(?:~|\.\.?)\//.test(item);
}

function packageLabel(item: string): { name: string; entry?: string } | undefined {
	if (isSourcePath(item)) return;
	// Pi's compact package labels use `package:entry`. Preserve bare names
	// because those are not always distinguishable from local extensions.
	const match = /^((?:@?[^\s:/]+\/)?[^\s:/]+):([^\s].*)$/.exec(item);
	return match ? { name: match[1], entry: match[2] } : item.startsWith("@") ? { name: item } : undefined;
}

function extensions(items: readonly string[], width: number, theme: StartupTheme, rowLimit: number): string[] {
	const packages = new Map<string, string[]>();
	const local: string[] = [];
	const paths: string[] = [];
	for (const item of items) {
		if (isSourcePath(item)) {
			paths.push(item);
			continue;
		}
		const label = packageLabel(item);
		if (!label) {
			local.push(item);
			continue;
		}
		const labels = packages.get(label.name) ?? [];
		if (label.entry) labels.push(label.entry);
		packages.set(label.name, labels);
	}
	// Packages with entries stack: one bullet for the name, then one dashed row
	// per entry, never rejoined by the multi-column packing. Bare packages keep
	// packing into columns so wide terminals stay dense.
	const packageRows = (limit: number) => {
		const rows: string[] = [];
		let bare: string[] = [];
		const flush = () => {
			if (!bare.length) return;
			rows.push(...bulletList(bare, width, theme, limit));
			bare = [];
		};
		for (const [name, entries] of packages) {
			if (!entries.length) {
				bare.push(name);
				continue;
			}
			flush();
			rows.push(...bulletList([name], width, theme, 0), ...entryList(entries, width, theme));
		}
		flush();
		return rows;
	};
	const groups = [
		{ title: "Local", count: local.length, rows: (limit: number) => bulletList(local, width, theme, limit) },
		{ title: "Packages", count: packages.size, rows: packageRows },
		{ title: "Source paths", count: paths.length, rows: (limit: number) => bulletList(paths, width, theme, limit) },
	].filter((group) => group.count > 0);
	const minimum = groups.map((group) => group.rows(0));
	const headings = width >= 14 ? Math.max(0, groups.length * 2 - 1) : 0;
	let spare = Math.max(0, rowLimit - headings - minimum.reduce((sum, rows) => sum + rows.length, 0));
	return groups.flatMap(({ title, rows: renderRows }, i) => {
		const rows = spare ? renderRows(minimum[i].length + spare) : minimum[i];
		spare -= rows.length - minimum[i].length;
		return [
			...(i && width >= 14 ? [""] : []),
			...(width >= 14 ? [theme.fg("text", `  ${title}`)] : []),
			...rows,
		];
	});
}

function resourceBody(key: Section, items: readonly string[], width: number, theme: StartupTheme, rowLimit = 0): string[] {
	return key === "Extensions" ? extensions(items, width, theme, rowLimit) : bulletList(items, width, theme, rowLimit, key !== "Context");
}

function resourceColumn(keys: readonly Section[], spaced: boolean, theme: StartupTheme, body: (key: Section) => string[]): string[] {
	return keys.flatMap((key, i) => [
		...(i && spaced ? [""] : []), theme.fg("mdHeading", `[${key}]`), ...body(key),
	]);
}

type ResourceBody = { rows: string[]; hidden: number };

function extensionPrefix(items: readonly string[], capacity: number): number {
	// A rendered list item may represent many entries from the same package.
	// Count distinct display items to rule out prefixes that cannot fit even
	// with three mini-columns and no headings, without rebuilding each one.
	const packages = new Set<string>();
	let count = 0;
	for (const [i, item] of items.entries()) {
		const label = packageLabel(item);
		if (label && packages.has(label.name)) continue;
		if (++count > capacity) return i;
		if (label) packages.add(label.name);
	}
	return items.length;
}

function fitResourceBody(key: Section, items: string[], width: number, limit: number, theme: StartupTheme): ResourceBody {
	const capacity = (limit - 1) * 3; // Reserve one row for the hidden-count marker.
	const upperBound = key === "Extensions" ? extensionPrefix(items, capacity) : capacity;
	for (let shown = Math.min(items.length - 1, upperBound); shown >= 0; shown--) {
		const rows = resourceBody(key, items.slice(0, shown), width, theme, limit - 1);
		if (rows.length < limit) {
			const indent = width >= 12 ? "  " : "";
			const hidden = items.length - shown;
			return { rows: [...rows, indent + theme.fg("dim", `… +${hidden} more`)], hidden };
		}
	}
	return { rows: [], hidden: items.length };
}

function columns(left: string[], right: string[], leftWidth: number, gutter = gap): string[] {
	return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => {
		const first = left[i] ?? "";
		return right[i] ? first + " ".repeat(Math.max(gutter, leftWidth + gutter - visibleWidth(first))) + right[i] : first;
	});
}

function blockWidth(lines: readonly string[]): number {
	return lines.reduce((widest, line) => Math.max(widest, visibleWidth(line)), 0);
}

export function renderStartupResources(width: number, data: StartupResources, theme: StartupTheme, hint?: string, maxRows = Infinity): string[] {
	if (width < 1) return [];
	// Drop the margins before replacing the original artwork with a wordmark.
	const inset = width >= portraitWidth ? Math.min(2, Math.floor((width - portraitWidth) / 2)) : width >= 16 ? 2 : 0;
	const contentWidth = width - inset * 2;
	const active = sections.filter((key) => data[key]?.length);
	const manySkills = (data.Skills?.length ?? 0) > manySkillsThreshold;
	const dedicatedSkills = manySkills && contentWidth >= 84 && active.length > 1;
	const leftBase = dedicatedSkills ? ["Skills"] as const : active.filter((key) => key === "Context" || key === "Skills");
	const rightBase = active.filter((key) => key === "Extensions" || (dedicatedSkills && key === "Context"));
	const hasPrompts = active.includes("Prompts");
	const dual = contentWidth >= 84 && leftBase.length > 0 && (rightBase.length > 0 || hasPrompts);
	const layouts: { art: string[]; side: number; dense?: boolean }[] = [];
	if (contentWidth >= portraitWidth) {
		// Keep the avatar beside both rails on ordinary desktop widths, even
		// when a taller window would have room to put it above them.
		const preferredSide = dual && contentWidth >= 105 ? portraitWidth + (contentWidth >= 128 ? 4 : 0) : 0;
		if (preferredSide) layouts.push({ art: portrait, side: preferredSide });
		layouts.push({ art: portrait, side: 0 });
		// Leave at least 33 columns for readable resources in short windows.
		if (preferredSide !== portraitWidth && contentWidth - portraitWidth - gap >= 33) {
			layouts.push({ art: portrait, side: portraitWidth });
			if (!dual) layouts.push({ art: portrait, side: portraitWidth, dense: true });
		}
		layouts.push({ art: portrait, side: 0, dense: true });
	} else layouts.push({ art: [], side: 0 });

	const render = ({ art, side, dense }: typeof layouts[number], fold: boolean) => {
		const logoWidth = side || contentWidth;
		const offset = " ".repeat(Math.floor((logoWidth - blockWidth(art)) / 2));
		const logo = art.length ? [
			...art.map((line) => offset + line),
			center(theme.fg("muted", `v${VERSION}`), logoWidth),
		] : [center(theme.fg("accent", "Pi"), logoWidth)];
		const start = side ? side + gap : 0;
		const hintWidth = hint ? visibleWidth(hint) : 0;
		const showHint = !!hint && hintWidth <= contentWidth;
		const endRows = showHint ? (dense ? 2 : 3) : 1;
		const portraitTopInset = 1;
		const budget = Math.max(side ? logo.length + portraitTopInset : 0, maxRows - endRows - (side ? 0 : logo.length + 1));
		let hidden = 0;
		const column = (keys: readonly Section[], area: number, rowLimit = budget) => {
			const bodies = new Map(keys.map((key) => [key, { rows: resourceBody(key, data[key]!, area, theme), hidden: 0 }]));
			const compose = () => resourceColumn(keys, !dense && area >= 14, theme, (key) => bodies.get(key)!.rows);
			const full = compose();
			if (full.length <= rowLimit) {
				let spare = rowLimit - full.length;
				for (const key of keys) {
					if (!spare) break;
					const body = bodies.get(key)!;
					const rows = resourceBody(key, data[key]!, area, theme, body.rows.length + spare);
					spare -= rows.length - body.rows.length;
					bodies.set(key, { rows, hidden: 0 });
				}
				return compose();
			}
			if (!fold) return full;
			const foldable = keys.filter((key) => key === "Skills" || key === "Extensions");
			if (!foldable.length) return full;
			const fixedRows = full.length - foldable.reduce((sum, key) => sum + bodies.get(key)!.rows.length, 0);
			let remaining = rowLimit - fixedRows;
			for (const [i, key] of foldable.entries()) {
				const limit = Math.max(1, Math.floor(remaining / (foldable.length - i)));
				const body = bodies.get(key)!;
				const fitted = body.rows.length <= limit ? { rows: resourceBody(key, data[key]!, area, theme, limit), hidden: 0 } : fitResourceBody(key, data[key]!, area, limit, theme);
				bodies.set(key, fitted);
				remaining -= fitted.rows.length;
			}
			// Reuse leftover rows if a short or grouped list didn't spend its share.
			for (const key of foldable) {
				const body = bodies.get(key)!;
				if (remaining > 0 && body.hidden) {
					const limit = body.rows.length + remaining;
					const full = resourceBody(key, data[key]!, area, theme, limit);
					const fitted = full.length <= limit ? { rows: full, hidden: 0 } : fitResourceBody(key, data[key]!, area, limit, theme);
					bodies.set(key, fitted);
					remaining -= fitted.rows.length - body.rows.length;
				}
				hidden += bodies.get(key)!.hidden;
			}
			return compose();
		};
		const resourceWidth = contentWidth - start;
		const splitWidth = resourceWidth - resourceGap;
		const halfWidth = Math.floor(splitWidth / 2);
		const leftWidth = dedicatedSkills ? Math.max(halfWidth, Math.min(Math.floor(splitWidth * 0.58), splitWidth - 30)) : halfWidth - 2;
		let resources: string[];
		if (dual) {
			const rightWidth = splitWidth - leftWidth;
			const leftWithPrompts = [...leftBase, "Prompts"] as const;
			const promptArea = rightBase.length ? leftWidth : resourceWidth;
			// Test the packed, unfolded left rail first: never hide skills just
			// to keep prompts under them when prompts can move to the right.
			const promptsFit = hasPrompts && resourceColumn(leftWithPrompts, !dense && promptArea >= 14, theme,
				(key) => resourceBody(key, data[key]!, promptArea, theme)).length <= budget;
			const leftKeys = promptsFit ? leftWithPrompts : leftBase;
			const rightKeys = hasPrompts && !promptsFit
				? (["Context", "Prompts", "Extensions"] as const).filter((key) => key === "Prompts" || rightBase.includes(key))
				: rightBase;
			const leftArea = rightKeys.length ? leftWidth : promptArea;
			let left = column(leftKeys, leftArea);
			let right = column(rightKeys, rightWidth);
			const height = Math.max(left.length, right.length);
			if (fold && height > budget) {
				// Reuse space beside an overfull column without increasing that
				// column's own budget and making the view scroll even farther.
				const leftLimit = Math.max(budget, right.length);
				const rightLimit = Math.max(budget, left.length);
				hidden = 0;
				left = column(leftKeys, leftArea, leftLimit);
				right = column(rightKeys, rightWidth, rightLimit);
			}
			// Use allocated widths for wrapping, but actual widths for placement.
			// Keep the rails together; a wide terminal can leave space on the right.
			const usedLeft = blockWidth(left);
			const spare = Math.max(0, splitWidth - usedLeft - blockWidth(right));
			const gutter = Math.min(8, resourceGap + Math.floor(spare / 10));
			resources = columns(left, right, usedLeft, gutter);
		} else resources = column(active, resourceWidth);
		const logoTop = Math.max(portraitTopInset, Math.floor((resources.length - logo.length) / 2));
		const block = side ? columns([...Array<string>(logoTop).fill(""), ...logo], resources, side) : resources;
		const visualLeft = side ? offset.length : 0;
		const spare = Math.max(0, contentWidth - blockWidth(block));
		const blockInset = side || dual ? Math.max(0, Math.min(10, Math.floor(spare / 3)) - visualLeft) : 0;
		const aligned = block.map((line) => line ? " ".repeat(blockInset) + line : "");
		const lines = side ? aligned : [...logo, "", ...aligned];
		const hintStart = start + blockInset;
		const end = showHint && hint ? [
			...(dense ? [] : [""]),
			hintStart + hintWidth <= contentWidth ? " ".repeat(hintStart) + theme.fg("dim", hint) : center(theme.fg("dim", hint), contentWidth),
			"",
		] : [""];
		return { lines: [...lines, ...end], hidden };
	};

	// Try rearranging the full-size portrait before folding either list.
	// Once folding is necessary, each column fits itself.
	for (const layout of layouts) {
		const full = render(layout, false);
		if (full.lines.length <= maxRows) return insetLines(full.lines);
	}
	const best = layouts.map((layout) => render(layout, true)).sort((a, b) => {
		const overflow = (lines: string[]) => Math.max(0, lines.length - maxRows);
		return overflow(a.lines) - overflow(b.lines) || a.hidden - b.hidden;
	})[0];
	return insetLines(best.lines);

	function insetLines(lines: string[]) {
		const indent = " ".repeat(inset);
		return lines.map((line) => line ? indent + truncateToWidth(line, contentWidth) : "");
	}
}

// Pi 1.8 keeps resources in a separate document child without a public data
// API. Recognize that specific component layout, not arbitrary chat text.
type Node = {
	children?: Node[];
	render: (width: number) => string[];
	build?: () => string;
	state?: { expanded?: boolean };
};
type Snapshot = { data: StartupResources; retained: Node[] };

function snapshot(panel: Node): Snapshot | undefined {
	const children = panel.children;
	if (!children?.length) return;
	const data: StartupResources = {};
	const excluded = new Set<number>();
	for (const [i, child] of children.entries()) {
		if (typeof child.build !== "function" || child.state?.expanded !== false) continue;
		const [title, body, ...rest] = stripVTControlCharacters(child.build()).split("\n");
		const key = sections.find((section) => title === `[${section}]`);
		if (!key) continue;
		// Don't hide an unfamiliar shape or partial capture.
		if (data[key] || rest.length || !body?.startsWith("  ") || !body.trim()) return;
		data[key] = body.trim().split(", ");
		excluded.add(i);
		if (i === 1 && spacer(children[0])) excluded.add(0);
		if (spacer(children[i + 1])) excluded.add(i + 1);
	}
	if (excluded.size) return { data, retained: children.filter((_, i) => !excluded.has(i)) };
}

function spacer(node: Node | undefined): boolean {
	return node?.constructor.name === "Spacer";
}

// Pi writes every transient notice (Ctrl+O toggles, model switches, thinking
// level changes) into the chat as one Spacer + ThemedText pair. Those notices
// are not a conversation: the welcome page stays, so count their rows and keep
// the hint pinned. Anything else in the chat is real output.
function welcomeNoticeRows(chat: Node, width: number): number | undefined {
	let rows = 0;
	for (const child of chat.children ?? []) {
		if (!spacer(child) && child.constructor.name !== "ThemedText") return;
		rows += child.render(width).length;
	}
	return rows;
}

function findStartup(root: Pick<Node, "children">): { header: Node; panel: Node; owner: Node; chat: Node } | undefined {
	const pending = [...(root.children ?? [])];
	const seen = new Set<Node>();
	while (pending.length) {
		const node = pending.shift()!;
		if (seen.has(node) || !Array.isArray(node.children)) continue;
		seen.add(node);
		const [owner, panel, chat] = node.children;
		const header = owner?.children?.find((child) => "onLogoClick" in child && typeof child.build === "function" && child.state);
		if (node.children.length === 3 && header && panel?.children && chat?.children) return { header, panel, owner, chat };
		pending.push(...node.children);
	}
}

export function attachStartupResources(tui: Pick<Node, "children"> & { mode?: "fullscreen" | "regular"; terminal?: { rows: number } }, theme: StartupTheme): (() => void) | undefined {
	if (process.env.PI_UI_NATIVE_STARTUP === "1") return;
	const found = findStartup(tui);
	if (!found) return;
	const { header, panel, owner, chat } = found;
	const nativeHeader = header.render;
	const nativePanel = panel.render;
	let children: Node[] | undefined;
	let cached: Snapshot | undefined;
	const getSnapshot = () => {
		// With expanded output, restore Pi's original shortcuts and full paths.
		if (!owner.children?.includes(header) || header.state?.expanded !== false) return;
		const current = panel.children;
		if (!current || (children?.length === current.length && children.every((child, i) => child === current[i]))) return cached;
		children = [...current];
		try { cached = snapshot(panel); } catch { cached = undefined; }
		return cached;
	};
	const compactHeader: Node["render"] = function (width) {
		return getSnapshot() ? [] : nativeHeader.call(this, width);
	};
	const compactPanel: Node["render"] = function (width) {
		const compact = getSnapshot();
		if (!compact) return nativePanel.call(this, width);
		const key = getKeybindings().getKeys("app.tools.expand")[0];
		const hint = key ? (width < 40 ? `${key} · show all` : `${key} · full resources and shortcuts`) : undefined;
		const retained = compact.retained.flatMap((child) => child.render(width));
		const height = tui.terminal?.rows;
		// Pin only the fullscreen welcome page without conversation output. Once
		// chat starts, keep the hint with the resources instead of leaving a
		// viewport-sized gap.
		const notices = welcomeNoticeRows(chat, width);
		const pinHint = !!hint && tui.mode === "fullscreen" && notices !== undefined;
		const pinnedSlack = 4;
		let reservedRows = pinHint ? 4 + pinnedSlack : 6;
		const mounted = tui.children;
		if (pinHint && mounted?.length === 7 && mounted[0].children?.[1] === panel) {
			// Pi 1.8 mounts the six input-dock components after the document.
			// Include widgets and multiline input. The slack already covers the
			// usual two-row notice; grow it only when a notice outgrows that.
			const dockRows = mounted.slice(1).reduce((sum, child) => sum + child.render(width).length, 0);
			const overhang = Math.max(0, (notices ?? 0) - (pinnedSlack - 1));
			reservedRows = Math.max(reservedRows, dockRows + pinnedSlack + overhang);
		}
		const budget = key && height && height > 0 ? Math.max(1, height - reservedRows - retained.length) : Infinity;
		const rows = renderStartupResources(width, compact.data, theme, hint, budget);
		if (pinHint && Number.isFinite(budget)) {
			const hintRow = rows.length - 2;
			if (rows[hintRow] && stripVTControlCharacters(rows[hintRow]).trim() === hint) {
				const spacer = Array<string>(1 + Math.max(0, Math.floor(budget) - rows.length)).fill("");
				return [...rows.slice(0, hintRow), ...retained, ...spacer, rows[hintRow].trimStart()];
			}
		}
		return [...rows, ...retained];
	};
	header.render = compactHeader;
	panel.render = compactPanel;
	return () => {
		if (header.render === compactHeader) header.render = nativeHeader;
		if (panel.render === compactPanel) panel.render = nativePanel;
	};
}
