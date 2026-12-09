/**
 * 面板快捷键的解析。
 *
 * 不从 ctrl+o 开始试：`ctrl+o` 是 Pi 的保留键（`app.tools.expand` 会直接拦掉扩展注册，
 * `app.tree.filter.cycleForward` 会刷一条警告）。与其每次启动都去试探一个注定失败的键，
 * 不如从 `alt+s` 开始，挑第一个没被用户 keybindings.json 占用的候选。
 *
 * 读用户的 keybindings.json 而不是 `getKeybindings()`：后者在扩展加载时还没合并默认定义。
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const PANEL_KEY_CANDIDATES = ["alt+s", "alt+p", "ctrl+alt+s", "f9"] as const;

export interface PanelKeyChoice {
	/** 实际注册的键。 */
	key: string;
}

type Bindings = Record<string, string | string[] | undefined>;

function readUserBindings(): Bindings {
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	try {
		const parsed: unknown = JSON.parse(readFileSync(join(agentDir, "keybindings.json"), "utf-8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Bindings) : {};
	} catch {
		return {};
	}
}

function keysOf(value: string | string[] | undefined): string[] {
	if (value === undefined) return [];
	return (Array.isArray(value) ? value : [value])
		.filter((key) => typeof key === "string")
		.map((key) => key.toLowerCase());
}

/** `readBindings` 仅供测试注入；运行时读用户的 keybindings.json。 */
export function resolvePanelKey(readBindings: () => Bindings = readUserBindings): PanelKeyChoice {
	let used: Set<string>;
	try {
		used = new Set(Object.values(readBindings()).flatMap(keysOf));
	} catch {
		used = new Set();
	}
	for (const key of PANEL_KEY_CANDIDATES) {
		if (!used.has(key)) return { key };
	}
	return { key: PANEL_KEY_CANDIDATES[0] };
}

/** `alt+s` → `Alt+S`，用于提示文案。 */
export function formatKey(key: string): string {
	return key
		.split("+")
		.map((part) => (part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
		.join("+");
}
