import { stripVTControlCharacters } from "node:util";
import { VERSION, type Theme } from "@earendil-works/pi-coding-agent";
import { getKeybindings, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

const sections = ["Context", "Skills", "Prompts", "Extensions"] as const;
type Section = typeof sections[number];
export type StartupResources = Partial<Record<Section, string[]>>;
type StartupTheme = Pick<Theme, "fg">;

const mark = ["██████", "██  ██", "██████", "██  ████", "██  ████"];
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

function resourceColumn(keys: readonly Section[], data: StartupResources, width: number, theme: StartupTheme): string[] {
	return keys.filter((key) => data[key]?.length).flatMap((key, i) => {
		const items = data[key]!;
		const rows = key === "Extensions" ? extensions(items, width, theme) : bulletList(items, width, theme, key !== "Context");
		return [...(i && width >= 14 ? [""] : []), theme.fg("mdHeading", `[${key}]`), ...rows];
	});
}

function columns(left: string[], right: string[], leftWidth: number): string[] {
	return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => {
		const first = left[i] ?? "";
		return right[i] ? first + " ".repeat(Math.max(gap, leftWidth + gap - visibleWidth(first))) + right[i] : first;
	});
}

export function renderStartupResources(width: number, data: StartupResources, theme: StartupTheme, hint?: string): string[] {
	if (width < 1) return [];
	const inset = width >= 16 ? 2 : 0;
	const contentWidth = width - inset * 2;
	const dual = contentWidth >= 84 && !!data.Extensions?.length && sections.slice(0, 3).some((key) => data[key]?.length);
	const triple = dual && contentWidth >= 128;
	const logo = (area: number) => {
		if (area < 16 && !triple) return [center(theme.fg("accent", "Pi"), area)];
		// Center the silhouette as one block so the short rows remain aligned.
		const offset = " ".repeat(Math.max(0, Math.floor((area - 8) / 2)));
		return [...mark.map((line) => offset + theme.fg("accent", line)), center(theme.fg("muted", `v${VERSION}`), area)];
	};
	let lines: string[];
	let hintOffset = 0;
	if (dual) {
		// The reference uses a regular grid, not content-dependent positions.
		// Assign all available cells without stretching gaps or the bullet text.
		const count = triple ? 3 : 2;
		const cellWidth = Math.floor((contentWidth - gap * (count - 1)) / count);
		const rightWidth = contentWidth - (cellWidth + gap) * (count - 1);
		const resources = columns(
			resourceColumn(sections.slice(0, 3), data, cellWidth, theme),
			resourceColumn(["Extensions"], data, rightWidth, theme),
			cellWidth,
		);
		if (triple) {
			const brand = logo(cellWidth);
			const offset = Math.max(0, Math.floor((resources.length - brand.length) / 2));
			lines = columns([...Array<string>(offset).fill(""), ...brand], resources, cellWidth);
			hintOffset = cellWidth + gap;
		} else lines = [...logo(contentWidth), "", ...resources];
	} else lines = [...logo(contentWidth), "", ...resourceColumn(sections, data, contentWidth, theme)];
	if (hint && hintOffset + visibleWidth(hint) <= contentWidth) {
		lines.push("", " ".repeat(hintOffset) + theme.fg("dim", hint));
	}
	const indent = " ".repeat(inset);
	return [...lines.map((line) => line ? indent + truncateToWidth(line, contentWidth) : ""), ""];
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

export function attachStartupResources(tui: Pick<Node, "children">, theme: StartupTheme): (() => void) | undefined {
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
		const hint = key ? `${key} · full resources and shortcuts` : undefined;
		return [...renderStartupResources(width, compact.data, theme, hint), ...compact.retained.flatMap((child) => child.render(width))];
	};
	header.render = compactHeader;
	panel.render = compactPanel;
	return () => {
		if (header.render === compactHeader) header.render = nativeHeader;
		if (panel.render === compactPanel) panel.render = nativePanel;
	};
}
