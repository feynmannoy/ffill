import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionContext, ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { FOOTER_HOST, FOOTER_SEGMENTS, registerFooter, renderStatusLine } from "./footer.ts";

const theme: Pick<Theme, "fg" | "style" | "appearance"> = {
	appearance: "dark",
	fg: (_color, text) => `\x1b[37m${text}\x1b[39m`,
	style: (text) => `\x1b[36m${text}\x1b[39m`,
};

const state = {
	cwd: "/tmp/demo",
	model: "gpt-6.2-sol",
	thinkingLevel: "medium" as const,
	context: { tokens: 61_700, contextWindow: 500_000, percent: 12.3 },
	cacheRead: 24_000,
};

function row(width: number, segments: readonly string[], plain = false): string {
	const [line] = renderStatusLine(width, theme, state, plain, "/tmp", segments);
	assert.ok(visibleWidth(line) <= width, `status line exceeds ${width} columns`);
	return stripVTControlCharacters(line);
}

test("外部段接在状态行最右侧，且不改动原有内容", () => {
	const normalize = (text: string): string => text.replace(/ {2,}/g, " ");
	const without = row(120, []);
	const withSegment = row(120, ["⠋ 2/3 sub"]);
	assert.match(withSegment, /cache in: 24k · ⠋ 2\/3 sub$/);
	assert.equal(normalize(withSegment).replace(/ · ⠋ 2\/3 sub$/, ""), normalize(without));
	assert.match(row(120, ["⠋ 2/3 sub"], true), /cache in: 24k \| ⠋ 2\/3 sub$/);
});

test("多个段按注册顺序拼接", () => {
	assert.match(row(120, ["1/2 sub", "guard"]), /cache in: 24k · 1\/2 sub · guard$/);
});

test("空间不足时先牺牲 cache，再让整行截断", () => {
	const withSegment = row(60, ["⠋ 2/3 sub"]);
	assert.doesNotMatch(withSegment, /cache in/);
	assert.match(withSegment, /2\/3 sub$/);
	const wide = row(120, ["⠋ 2/3 sub"]);
	assert.match(wide, /cache in/);
	for (let width = 1; width <= 120; width++) {
		row(width, ["⠋ 3/3 sub"]);
		row(width, []);
	}
});

test("空段被忽略，不会留下空分隔符", () => {
	assert.equal(row(120, ["", "  "]).includes("··"), false);
	assert.match(row(120, ["", "   "]), /cache in: 24k$/);
});

test("registerFooter 把重绘入口交给外部，并在 dispose 后收回", () => {
	type FooterFactory = NonNullable<Parameters<ExtensionUIContext["setFooter"]>[0]>;
	type WidgetFactory = NonNullable<Parameters<ExtensionUIContext["setWidget"]>[1]>;
	let start!: (event: unknown, ctx: ExtensionContext) => void;
	let shutdown!: () => void;
	let widget: WidgetFactory | undefined;
	registerFooter({
		on(event: string, handler: typeof start) {
			if (event === "session_start") start = handler;
			else if (event === "session_shutdown") shutdown = () => handler(undefined, {} as ExtensionContext);
		},
	} as never);

	const registry = new Map<string, () => string | null>();
	(globalThis as unknown as Record<symbol, unknown>)[FOOTER_SEGMENTS] = registry;
	registry.set("subagent", () => "⠋ 1/1 sub");

	const ctx = {
		mode: "tui", cwd: "/tmp",
		model: { id: "gpt-6.2-sol" },
		thinkingLevel: "medium",
		getContextUsage: () => ({ tokens: 1000, contextWindow: 500_000, percent: 0.2 }),
		sessionManager: { getLeafId: () => null },
		ui: {
			setWidget(_key: string, value: WidgetFactory) { widget = value; },
			setFooter(_value: FooterFactory) {},
		},
	};
	let renders = 0;
	start({}, ctx as unknown as ExtensionContext);
	const component = (widget as WidgetFactory | undefined)?.(
		{ requestRender: () => renders++ } as never,
		theme as Theme,
	);
	assert.ok(component);
	const host = (globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST] as { requestRender(): void };
	assert.equal(typeof host.requestRender, "function");
	host.requestRender();
	assert.equal(renders, 1);
	assert.match(stripVTControlCharacters(component!.render(120)[0]), /⠋ 1\/1 sub$/);

	registry.set("subagent", () => null);
	assert.doesNotMatch(stripVTControlCharacters(component!.render(120)[0]), /sub$/);

	component!.dispose?.();
	assert.equal((globalThis as unknown as Record<symbol, unknown>)[FOOTER_HOST], undefined);
	shutdown();
	delete (globalThis as unknown as Record<symbol, unknown>)[FOOTER_SEGMENTS];
});
