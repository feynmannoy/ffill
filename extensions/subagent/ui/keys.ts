import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";

export const PANEL_KEY = "ctrl+p";
export const PANEL_KEY_LABEL = "Ctrl+P";

// Pi 的扩展冲突检查也包含选择器内的绑定。扩展加载时拿不到合并后的键位，
// 因此只有这些默认占用 Ctrl+P 的动作都已显式让出时才注册。
const defaultOwners = [
	["app.model.cycleForward", "cycleModelForward"],
	["app.session.togglePath", "toggleSessionPath"],
	["app.models.toggleProvider"],
] as const;

type Bindings = Record<string, unknown>;

function readUserBindings(): Bindings {
	const parsed: unknown = JSON.parse(readFileSync(join(getAgentDir(), "keybindings.json"), "utf-8").replace(/^\uFEFF/, ""));
	return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Bindings) : {};
}

function keysOf(value: unknown): string[] | undefined {
	if (typeof value === "string") return [value];
	if (Array.isArray(value) && value.every((key) => typeof key === "string")) return value;
	return undefined;
}

const namedKeys = new Set<unknown>(Object.values(Key));

function isValidKey(key: string): boolean {
	const prefix = /^(?:(?:ctrl|shift|alt|super)\+)*/.exec(key)![0];
	const modifiers = prefix.match(/\w+(?=\+)/g) ?? [];
	const base = key.slice(prefix.length);
	return new Set(modifiers).size === modifiers.length && (/^[a-z0-9]$/.test(base) || namedKeys.has(base));
}

export function resolvePanelKey(readBindings: () => Bindings = readUserBindings): typeof PANEL_KEY | undefined {
	try {
		const bindings = readBindings();
		for (const [id, legacy] of defaultOwners) {
			const value = Object.hasOwn(bindings, id) ? bindings[id] : legacy ? bindings[legacy] : undefined;
			// 无效配置会被 Pi 丢弃，原来的默认 Ctrl+P 仍生效。
			if (!keysOf(value)?.every(isValidKey)) return;
		}
		const used = Object.values(bindings).some((value) => keysOf(value)?.some((key) => key.toLowerCase() === PANEL_KEY));
		return used ? undefined : PANEL_KEY;
	} catch {
		return undefined;
	}
}
