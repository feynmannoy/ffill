/**
 * 面板快捷键的解析。
 *
 * 只有用户显式禁用模型循环，才优先尝试 `ctrl+p`；否则从 `alt+p` 开始。
 *
 * 读用户的 keybindings.json 而不是 `getKeybindings()`：后者在扩展加载时还没合并默认定义。
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const PANEL_KEY_CANDIDATES = ["alt+p", "ctrl+alt+s", "f9"] as const;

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
	let bindings: Bindings;
	try {
		bindings = readBindings();
	} catch {
		bindings = {};
	}
	const used = new Set(Object.values(bindings).flatMap(keysOf));
	const cyclingDisabled = [bindings["app.model.cycleForward"], bindings["app.model.cycleBackward"]]
		.every((keys) => Array.isArray(keys) && keys.length === 0);
	if (cyclingDisabled && !used.has("ctrl+p")) return { key: "ctrl+p" };
	for (const key of PANEL_KEY_CANDIDATES) {
		if (!used.has(key)) return { key };
	}
	return { key: PANEL_KEY_CANDIDATES[0] };
}

/** `alt+p` → `Alt+P`，用于提示文案。 */
export function formatKey(key: string): string {
	return key
		.split("+")
		.map((part) => (part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
		.join("+");
}
