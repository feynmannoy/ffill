import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { Container, Spacer, visibleWidth } from "@earendil-works/pi-tui";
import { attachStartupResources, renderStartupResources } from "./startup-resources.ts";

const theme = { fg: (_color: string, text: string) => `\x1b[32m${text}\x1b[39m` };
const data = {
	Context: ["~/项目/AGENTS.md"],
	Skills: ["prototype", "impeccable", "very-long-".repeat(9)],
	Prompts: ["/review-loop"],
	Extensions: ["owner/package:guard", "owner/package:ui", "a-local-extension.ts"],
};
const plain = stripVTControlCharacters;

test("startup layout stacks, splits resources, then puts the mark in its own column", () => {
	const firstRow = (width: number) => renderStartupResources(width, data, theme).map(plain);
	const narrow = firstRow(58);
	assert.ok(narrow.findIndex((line) => line.includes("[Context]")) < narrow.findIndex((line) => line.includes("[Extensions]")));
	const middle = firstRow(96);
	assert.match(middle[0], /[▀▄█]/);
	assert.ok(middle.some((line) => /\[Context\].*\[(Skills|Prompts|Extensions)\]/.test(line)));
	const wide = firstRow(140);
	assert.match(wide[0], /\[Context\].*\[(Skills|Prompts|Extensions)\]/);
	assert.equal(wide.filter((line) => /[▀▄█]/.test(line)).length, 8);
	assert.ok(wide.some((line) => /v\d+\.\d+\.\d+/.test(line)));
	assert.ok(wide.some((line) => /owner\/package: guard · ui/.test(line)));
	for (let width = 1; width <= 180; width++) {
		for (const line of renderStartupResources(width, data, theme, "ctrl+o · full resources and shortcuts")) {
			assert.ok(visibleWidth(line) <= width, `overflow at ${width}: ${plain(line)}`);
		}
	}
});

test("Apex cells keep the terminal background transparent and support indexed color", () => {
	const truecolor = renderStartupResources(60, data, theme);
	assert.match(truecolor[0], /\x1b\[38;2;207;54;28m▄\x1b\[39;49m {2}/);
	assert.ok(truecolor.slice(0, 8).some((line) => /\x1b\[48;2;/.test(line)));
	const indexed = renderStartupResources(60, data, { ...theme, getColorMode: () => "256color" });
	assert.match(indexed[0], /\x1b\[38;5;\d+m/);
	assert.deepEqual(indexed.slice(0, 8).map(plain), truecolor.slice(0, 8).map(plain));
});

test("welcome lists keep bullets and flow down aligned mini-columns as width grows", () => {
	const sparse = {
		Context: [".pi/agent/AGENTS.md"],
		Skills: ["council-mode", "ego-browser", "ego-reach", "grilling", "impeccable", "pi-subagents", "prototype", "skill-creator"],
		Prompts: ["/council", "/gather-context-and-clarify", "/parallel-cleanup", "/parallel-research", "/parallel-review", "/review-loop"],
		Extensions: ["ui"],
	};
	const narrow = renderStartupResources(60, sparse, theme).map(plain).join("\n");
	assert.match(narrow, /\[Context\]\n {4}• \.pi\/agent\/AGENTS\.md/);
	assert.match(narrow, /\n\n {2}\[Skills\]/);
	assert.match(narrow, /\[Extensions\]\n {4}Local\n {4}• ui/);
	const wide = renderStartupResources(192, sparse, theme).map(plain);
	assert.match(wide[0], /\[Context\].*\[Extensions\]/);
	assert.ok(wide.some((line) => /• council-mode +• impeccable/.test(line)));
	assert.ok(wide.some((line) => /• ego-browser +• pi-subagents/.test(line)));
	const wider = renderStartupResources(240, sparse, theme).map(plain);
	assert.ok(wider[0].indexOf("[Extensions]") > wide[0].indexOf("[Extensions]"));
});

test("startup uses the available rows and counts hidden entries without clipping names", () => {
	const crowded = {
		Context: ["~/AGENTS.md"],
		Skills: Array.from({ length: 32 }, (_, i) => `skill-${i}`),
		Prompts: ["/review"],
		Extensions: Array.from({ length: 30 }, (_, i) => `@workspace/extension-${i}`),
	};
	const hint = "ctrl+o · full resources and shortcuts";
	for (const width of [60, 104, 156]) {
		const full = renderStartupResources(width, crowded, theme, hint);
		assert.deepEqual(renderStartupResources(width, crowded, theme, hint, full.length), full);
		const compact = renderStartupResources(width, crowded, theme, hint, 26);
		assert.ok(compact.length <= 26);
		const text = compact.map(plain).join("\n");
		assert.match(text, /\[Context\][\s\S]*~\/AGENTS\.md/);
		assert.match(text, /\[Prompts\][\s\S]*\/review/);
		assert.match(text, /ctrl\+o/);
		const expected = [32 - [...text.matchAll(/skill-\d+/g)].length, 30 - [...text.matchAll(/extension-\d+/g)].length];
		const markers = [...text.matchAll(/… \+(\d+) more/g)].map((match) => Number(match[1]));
		assert.ok(markers.length > 0);
		assert.deepEqual(markers.sort(), expected.filter(Boolean).sort());
	}
});

function fixture() {
	function expandable(text: string) {
		return { state: { expanded: false }, build: () => text, render: () => [text], invalidate() {} };
	}
	const header = { ...expandable("native startup shortcuts"), onLogoClick: undefined };
	const owner = new Container();
	owner.addChild(header);
	const panel = new Container();
	const doc = new Container();
	doc.addChild(owner);
	doc.addChild(panel);
	doc.addChild(new Container());
	const root = new Container();
	root.addChild(doc);
	const section = expandable("[Extensions]\n  owner/package:guard, owner/package:ui");
	const warning = expandable("[Extension issues]\n  keep this warning");
	return { root, panel, owner, header, section, warning };
}

test("bridge waits for native resources, keeps warnings, and restores the native view", () => {
	const { root, panel, owner, header, section, warning } = fixture();
	const dispose = attachStartupResources(root, theme);
	assert.ok(dispose);
	assert.deepEqual(root.render(96), ["native startup shortcuts"]);
	panel.addChild(section);
	panel.addChild(new Spacer(1));
	panel.addChild(warning);
	const composed = root.render(96).map(plain).join("\n");
	assert.match(composed, /owner\/package: guard · ui/);
	assert.match(composed, /keep this warning/);
	assert.doesNotMatch(composed, /native startup shortcuts|owner\/package:guard/);
	header.state.expanded = true;
	assert.match(root.render(96).join("\n"), /native startup shortcuts[\s\S]*owner\/package:guard/);
	header.state.expanded = false;
	owner.children[0] = { render: () => ["other extension header"], invalidate() {} };
	assert.match(root.render(96).join("\n"), /other extension header[\s\S]*owner\/package:guard/);
	owner.children[0] = header;
	dispose();
	assert.match(root.render(96).join("\n"), /native startup shortcuts[\s\S]*owner\/package:guard/);
});

test("bridge leaves unfamiliar resource layouts alone", () => {
	const { root, panel, section } = fixture();
	section.build = () => "[Extensions]\nresource rows changed";
	panel.addChild(section);
	const before = root.render(96);
	attachStartupResources(root, theme);
	assert.deepEqual(root.render(96), before);
});
