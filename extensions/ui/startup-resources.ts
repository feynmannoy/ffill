import { stripVTControlCharacters } from "node:util";
import { VERSION, type Theme } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, foregroundAnsi, getKeybindings, rgbColor, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

const sections = ["Context", "Skills", "Prompts", "Extensions"] as const;
type Section = typeof sections[number];
export type StartupResources = Partial<Record<Section, string[]>>;
type StartupTheme = Pick<Theme, "fg"> & Partial<Pick<Theme, "getColorMode">>;

// Apex artwork sampled from the supplied JPG, with the dividers and arrow
// cleaned up at 12×16 pixels. Dots use the terminal's own background.
const apexPixels = [
	"R...R...R...",
	"RR..RR..RR..",
	"RRR.RRR.RRR.",
	"RRR.RKR.RRRR",
	"RRR.RKK.RRRR",
	"RRR.KKKKRRRR",
	"RRRKKKKKRRRR",
	"RRRKKRRKKRRR",
	"RRKKKRRKKKRR",
	"RRKKRRRRKKRR",
	"RKKKRRRRKKKR",
	"RKKRRRRRRKKR",
	"KKKKKRRKKKKK",
	"RKK.RRR.RKKR",
	".RR.RRR.RRR.",
	"..R.RRR.RR..",
];
const markWidth = apexPixels[0].length;
const apexColors = { R: rgbColor(207, 54, 28), K: rgbColor(12, 12, 15) };

function apexMark(theme: StartupTheme): string[] {
	const mode = theme.getColorMode?.() ?? "truecolor";
	const reset = "\x1b[39;49m";
	return apexPixels.filter((_, row) => row % 2 === 0).map((upper, row) => {
		const lower = apexPixels[row * 2 + 1];
		return Array.from(upper, (pixel, x) => {
			const top = apexColors[pixel as keyof typeof apexColors];
			const bottom = apexColors[lower[x] as keyof typeof apexColors];
			if (!top && !bottom) return " ";
			if (!top) return foregroundAnsi(bottom, mode) + "▄" + reset;
			if (!bottom || top === bottom) return foregroundAnsi(top, mode) + (bottom ? "█" : "▀") + reset;
			return foregroundAnsi(top, mode) + backgroundAnsi(bottom, mode) + "▀" + reset;
		}).join("");
	});
}
const gap = 4;

function center(text: string, width: number): string {
	const line = truncateToWidth(text, width);
	return " ".repeat(Math.max(0, Math.floor((width - visibleWidth(line)) / 2))) + line;
}

// Inspired by pi-welcome-screen: keep each entry a bullet, then flow long
// lists down the first mini-column before starting the second or third.
function bulletList(items: readonly string[], width: number, theme: StartupTheme, grid = false): string[] {
	const inset = width >= 12 ? "  " : "";
	const listWidth = width - inset.length;
	const bullet = listWidth >= 4 ? "• " : "";
	const maxColumns = grid && items.length > 6 ? Math.min(3, Math.floor((listWidth + 2) / 24)) : 1;
	for (let count = maxColumns; count > 1; count--) {
		const cell = Math.floor((listWidth - (count - 1) * 2) / count);
		if (items.some((item) => visibleWidth(bullet + item) > cell)) continue;
		const height = Math.ceil(items.length / count);
		return Array.from({ length: height }, (_, row) => {
			const cells = Array.from({ length: count }, (_, col) => {
				const item = items[col * height + row];
				const label = item === undefined ? "" : bullet + item;
				return label + " ".repeat(cell - visibleWidth(label));
			});
			return inset + theme.fg("muted", cells.join("  ").trimEnd());
		});
	}
	return items.flatMap((item) => wrapTextWithAnsi(item, listWidth - bullet.length)
		.map((line, i) => inset + theme.fg("muted", (i ? " ".repeat(bullet.length) : bullet) + line)));
}

function extensions(items: readonly string[], width: number, theme: StartupTheme): string[] {
	const packages = new Map<string, string[]>();
	const local: string[] = [];
	const paths: string[] = [];
	for (const item of items) {
		// Pi's compact package labels use `package:entry`. Keep bare names intact;
		// the compact list cannot always distinguish a local name from a package.
		const entry = /^((?:@?[^\s:/]+\/)?[^\s:/]+):([^\s].*)$/.exec(item);
		if (/^(?:[A-Za-z]:)?[\\/]|^(?:~|\.\.?)\//.test(item)) {
			paths.push(item);
			continue;
		}
		if (!entry) {
			if (item.startsWith("@")) { if (!packages.has(item)) packages.set(item, []); }
			else local.push(item);
			continue;
		}
		const [, name, label] = entry;
		const labels = packages.get(name) ?? [];
		labels.push(label);
		packages.set(name, labels);
	}
	const groups = [
		{ title: "Local", items: local, grid: true },
		{ title: "Packages", items: Array.from(packages, ([name, labels]) => labels.length ? `${name}: ${labels.join(" · ")}` : name), grid: false },
		{ title: "Source paths", items: paths, grid: false },
	];
	return groups.filter(({ items }) => items.length).flatMap(({ title, items, grid }, i) => [
		...(i && width >= 14 ? [""] : []),
		...(width >= 14 ? [theme.fg("text", `  ${title}`)] : []),
		...bulletList(items, width, theme, grid),
	]);
}

function resourceBody(key: Section, items: readonly string[], width: number, theme: StartupTheme): string[] {
	return key === "Extensions" ? extensions(items, width, theme) : bulletList(items, width, theme, key !== "Context");
}

function resourceColumn(keys: readonly Section[], width: number, theme: StartupTheme, body: (key: Section, width: number) => string[]): string[] {
	return keys.flatMap((key, i) => [
		...(i && width >= 14 ? [""] : []), theme.fg("mdHeading", `[${key}]`), ...body(key, width),
	]);
}

function fitResourceBody(key: "Skills" | "Extensions", items: string[], width: number, limit: number, theme: StartupTheme): string[] {
	// The marker takes one line. Try complete entries only: never clip a wrapped
	// name or leave an extension group heading with no entries beneath it.
	for (let shown = Math.min(items.length - 1, (limit - 1) * 3); shown >= 0; shown--) {
		const rows = resourceBody(key, items.slice(0, shown), width, theme);
		if (rows.length < limit) {
			const indent = width >= 12 ? "  " : "";
			return [...rows, indent + theme.fg("dim", `… +${items.length - shown} more`)];
		}
	}
	return [];
}

function columns(left: string[], right: string[], leftWidth: number): string[] {
	return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => {
		const first = left[i] ?? "";
		return right[i] ? first + " ".repeat(Math.max(gap, leftWidth + gap - visibleWidth(first))) + right[i] : first;
	});
}

export function renderStartupResources(width: number, data: StartupResources, theme: StartupTheme, hint?: string, maxRows = Infinity): string[] {
	if (width < 1) return [];
	const inset = width >= 16 ? 2 : 0;
	const contentWidth = width - inset * 2;
	const dual = contentWidth >= 84 && !!data.Extensions?.length && sections.slice(0, 3).some((key) => data[key]?.length);
	const triple = dual && contentWidth >= 128;
	const logo = (area: number) => {
		if (area < 16 && !triple) return [center(theme.fg("accent", "Pi"), area)];
		// Center the silhouette as one block so the short rows remain aligned.
		const offset = " ".repeat(Math.floor((area - markWidth) / 2));
		return [...apexMark(theme).map((line) => offset + line), center(theme.fg("muted", `v${VERSION}`), area)];
	};
	const active = sections.filter((key) => data[key]?.length);
	const bodies = new Map<Section, string[]>();
	const compose = (skillLimit = Infinity, extensionLimit = skillLimit) => {
		const column = (keys: readonly Section[], area: number) => resourceColumn(keys, area, theme, (key, w) => {
			const items = data[key]!;
			let rows = bodies.get(key);
			if (!rows) {
				rows = resourceBody(key, items, w, theme);
				bodies.set(key, rows);
			}
			if (key === "Skills" && rows.length > skillLimit) return fitResourceBody(key, items, w, skillLimit, theme);
			if (key === "Extensions" && rows.length > extensionLimit) return fitResourceBody(key, items, w, extensionLimit, theme);
			return rows;
		});
		let lines: string[];
		let hintOffset = 0;
		if (dual) {
			// Keep the same regular grid and bullet layout when lists are shortened.
			const count = triple ? 3 : 2;
			const cellWidth = Math.floor((contentWidth - gap * (count - 1)) / count);
			const rightWidth = contentWidth - (cellWidth + gap) * (count - 1);
			const resources = columns(column(active.filter((key) => key !== "Extensions"), cellWidth), column(["Extensions"], rightWidth), cellWidth);
			if (triple) {
				const brand = logo(cellWidth);
				const offset = Math.max(0, Math.floor((resources.length - brand.length) / 2));
				lines = columns([...Array<string>(offset).fill(""), ...brand], resources, cellWidth);
				hintOffset = cellWidth + gap;
			} else lines = [...logo(contentWidth), "", ...resources];
		} else lines = [...logo(contentWidth), "", ...column(active, contentWidth)];
		if (hint && hintOffset + visibleWidth(hint) <= contentWidth) {
			lines.push("", " ".repeat(hintOffset) + theme.fg("dim", hint));
		}
		return [...lines, ""];
	};
	let lines = compose();
	if (lines.length > maxRows) {
		const skillRows = bodies.get("Skills")?.length ?? 0;
		const extensionRows = bodies.get("Extensions")?.length ?? 0;
		const largestLimit = Math.max(1, Math.floor(maxRows) - 1);
		if (dual) {
			// Each column can use the full vertical budget independently.
			const choose = (rows: number, trial: (limit: number) => string[]) => {
				if (trial(Infinity).length <= maxRows) return Infinity;
				for (let limit = Math.min(rows - 1, largestLimit); limit > 1; limit--) {
					if (trial(limit).length <= maxRows) return limit;
				}
				return 1;
			};
			lines = compose(choose(skillRows, (limit) => compose(limit, 1)), choose(extensionRows, (limit) => compose(1, limit)));
		} else {
			for (let limit = Math.min(Math.max(skillRows, extensionRows) - 1, largestLimit); limit >= 1; limit--) {
				lines = compose(limit);
				if (lines.length <= maxRows) break;
			}
		}
	}
	const indent = " ".repeat(inset);
	return lines.map((line) => line ? indent + truncateToWidth(line, contentWidth) : "");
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

function findStartup(root: Pick<Node, "children">): { header: Node; panel: Node; owner: Node } | undefined {
	const pending = [...(root.children ?? [])];
	const seen = new Set<Node>();
	while (pending.length) {
		const node = pending.shift()!;
		if (seen.has(node) || !Array.isArray(node.children)) continue;
		seen.add(node);
		const [owner, panel, chat] = node.children;
		const header = owner?.children?.find((child) => "onLogoClick" in child && typeof child.build === "function" && child.state);
		if (node.children.length === 3 && header && panel?.children && chat?.children) return { header, panel, owner };
		pending.push(...node.children);
	}
}

export function attachStartupResources(tui: Pick<Node, "children"> & { terminal?: { rows: number } }, theme: StartupTheme): (() => void) | undefined {
	if (process.env.PI_UI_NATIVE_STARTUP === "1") return;
	const found = findStartup(tui);
	if (!found) return;
	const { header, panel, owner } = found;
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
		// Leave room for the prompt, status line and startup spacing. Diagnostics
		// are never folded; subtract their height from the preview instead.
		const budget = key && height && height > 0 ? Math.max(1, height - 9 - retained.length) : Infinity;
		return [...renderStartupResources(width, compact.data, theme, hint, budget), ...retained];
	};
	header.render = compactHeader;
	panel.render = compactPanel;
	return () => {
		if (header.render === compactHeader) header.render = nativeHeader;
		if (panel.render === compactPanel) panel.render = nativePanel;
	};
}
