import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { Container, getKeybindings, KeybindingsManager, setKeybindings, Spacer, visibleWidth } from "@earendil-works/pi-tui";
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
	assert.match(middle[0], /⣇⣿⠘⣿/);
	assert.ok(middle.some((line) => /\[Context\].*\[(Skills|Prompts|Extensions)\]/.test(line)));
	const wide = firstRow(140);
	assert.match(wide[0], /\[Context\].*\[(Skills|Prompts|Extensions)\]/);
	assert.doesNotMatch(wide[0], /[\u2800-\u28ff]/);
	assert.match(wide[1], /⣇⣿⠘⣿/);
	assert.equal(wide.filter((line) => /[\u2800-\u28ff]/.test(line)).length, 14);
	assert.ok(wide.some((line) => /v\d+\.\d+\.\d+/.test(line)));
	assert.ok(wide.some((line) => /• owner\/package\s*$/.test(line)));
	assert.ok(wide.some((line) => /– guard/.test(line)));
	assert.ok(wide.some((line) => /– ui/.test(line)));
	for (let width = 1; width <= 180; width++) {
		for (const line of renderStartupResources(width, data, theme, "ctrl+o · full resources and shortcuts")) {
			assert.ok(visibleWidth(line) <= width, `overflow at ${width}: ${plain(line)}`);
		}
	}
});

test("sections flow down the left rail before moving to the right without packing their items", () => {
	const resources = {
		Context: ["~/AGENTS.md"],
		Prompts: ["/review", "/cleanup", "/search"],
		Skills: Array.from({ length: 14 }, (_, i) => `skill-${i + 1}`),
		Extensions: ["ui", "guard", "web"],
	};
	const headings = (width: number, height: number) => renderStartupResources(width, resources, theme, undefined, height).map(plain)
		.flatMap((line, row) => [...line.matchAll(/\[(Context|Prompts|Skills|Extensions)\]/g)].map((match) => ({ name: match[1], row, col: match.index })))
		.sort((a, b) => a.col - b.col || a.row - b.row);
	const order = ["Context", "Prompts", "Skills", "Extensions"];
	const narrow = headings(58, Infinity);
	assert.deepEqual(narrow.map(({ name }) => name), order);
	assert.equal(new Set(narrow.map(({ col }) => col)).size, 1);
	const tall = headings(156, Infinity);
	assert.deepEqual(tall.map(({ name }) => name), order);
	assert.equal(tall[0].col, tall[2].col);
	assert.ok(tall[3].col > tall[2].col);
	const shorter = headings(156, 22);
	assert.deepEqual(shorter.map(({ name }) => name), order);
	assert.equal(shorter[0].col, shorter[1].col);
	assert.equal(shorter[2].col, shorter[1].col);
	assert.ok(shorter[3].col > shorter[2].col);
	const rows = renderStartupResources(156, resources, theme, undefined, 22).map(plain);
	assert.ok(rows.some((line) => line.search(/• skill-1\b/) === shorter[2].col + 2));
	assert.ok(rows.some((line) => line.indexOf("• skill-14") === shorter[3].col + 2));
	assert.doesNotMatch(rows.join("\n"), /\+\d+ more/);
});

test("wide windows keep a stable left inset and a compact gap between resource rails", () => {
	const context = "~/项目/AGENTS.md";
	const resources = { Context: [context], Skills: ["prototype", "impeccable"], Prompts: ["/review"], Extensions: ["ui"] };
	for (const width of [156, 208]) {
		const lines = renderStartupResources(width, resources, theme).map(plain).filter((line) => line.trim());
		const left = Math.min(...lines.map((line) => line.search(/\S/)));
		const right = width - Math.max(...lines.map(visibleWidth));
		assert.equal(left, 12);
		assert.ok(right > left);
		const titles = lines.find((line) => line.includes("[Context]"))!;
		const gutter = titles.indexOf("[Extensions]") - titles.indexOf("[Context]") - visibleWidth(`  • ${context}`);
		assert.ok(gutter >= 2 && gutter <= 8);
	}
});

test("the portrait stays uncolored and keeps every row aligned as a block", () => {
	const lines = renderStartupResources(60, data, theme);
	const art = lines.slice(0, 14);
	assert.match(art[0], /^ +⣇⣿⠘⣿/);
	assert.ok(art.every((line) => /^ +[\u2800-\u28ff]+$/.test(line)));
	assert.equal(new Set(art.map((line) => line.search(/\S/))).size, 1);
	assert.ok(art.every((line) => visibleWidth(line.trimStart()) === 30));
	for (const width of [30, 32, 34]) {
		assert.deepEqual(renderStartupResources(width, data, theme).slice(0, 14).map((line) => line.trimStart()), art.map((line) => line.trimStart()));
	}
	assert.match(plain(renderStartupResources(29, data, theme)[0]), /Pi/);
});

test("welcome lists keep one column when there are enough rows", () => {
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
	const wide = renderStartupResources(140, sparse, theme).map(plain);
	assert.match(wide[0], /\[Context\].*\[Extensions\]/);
	const left = wide.map((line) => line.slice(0, wide[0].indexOf("[Extensions]")));
	assert.ok(left.some((line) => /• council-mode\s*$/.test(line)));
	assert.ok(left.some((line) => /• skill-creator\s*$/.test(line)));
	const wider = renderStartupResources(240, sparse, theme).map(plain);
	assert.equal(wider[0].indexOf("[Context]"), wide[0].indexOf("[Context]"));
	assert.ok(Math.abs(wider[0].indexOf("[Extensions]") - wide[0].indexOf("[Extensions]")) <= 6);
});

test("each resource type fills the first list column before opening a second, never a third", () => {
	const items = Array.from({ length: 12 }, (_, i) => `item${String(i + 1).padStart(2, "0")}`);
	for (const [key, prefix] of [["Context", "~/"], ["Skills", ""], ["Prompts", "/"], ["Extensions", ""], ["Extensions", "@x/"], ["Extensions", "~/"]] as const) {
		const resources = { [key]: items.map((item) => prefix + item) };
		const overhead = key === "Extensions" ? 19 : 18;
		const itemRows = (space: number, width = 60) => renderStartupResources(width, resources, theme, undefined, overhead + space).map(plain).filter((line) => line.includes("•"));
		const names = (line: string) => line.match(/item\d+/g);
		assert.deepEqual(itemRows(12).map(names), items.map((item) => [item]));
		assert.deepEqual(itemRows(7).map(names), items.slice(0, 7).map((item, i) => [item, ...items.slice(i + 7, i + 8)]));
		assert.deepEqual(itemRows(6).map(names), items.slice(0, 6).map((item, i) => [item, items[i + 6]]));
		assert.ok(itemRows(5).every((line) => (names(line)?.length ?? 0) <= 2));
	}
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

test("a short 110-column welcome fills the left rail and packs 33 skills before hiding any", () => {
	const skills = ["arena", "bro", "code-review", "codebase-design", "correct", "create-verification-skill", "domain-modeling",
		...Array.from({ length: 26 }, (_, i) => `skill-${i + 8}`)];
	const resources = {
		Context: [".pi/agent/AGENTS.md"],
		Skills: skills,
		Extensions: ["done-bell.ts", "@estebanforge/pi-rtk-optimizer", "feynmannoy/ffill:guard", "feynmannoy/ffill:subagent", "feynmannoy/ffill:ui", "feynmannoy/ffill:web-tools"],
	};
	const hint = "ctrl+o · full resources and shortcuts";
	const rows = renderStartupResources(110, resources, theme, hint, 22).map(plain);
	const left = rows[0].indexOf("[Context]");
	const right = rows.find((line) => line.includes("[Extensions]"))!.indexOf("[Extensions]");
	assert.ok(right > left);
	assert.equal(rows.find((line) => line.includes("[Skills]"))!.indexOf("[Skills]"), left);
	assert.ok(rows.some((line) => (line.slice(left, right).match(/• /g) ?? []).length === 2));
	assert.ok(rows.some((line) => line.slice(right).includes("• skill-")));
	assert.ok(rows.length <= 22 && rows.every((line) => visibleWidth(line) <= 110));
	assert.doesNotMatch(rows.join("\n"), /\+\d+ more/);
	for (const name of skills.slice(7)) assert.match(rows.join("\n"), new RegExp(`\\b${name}\\b`));
	assert.match(rows.join("\n"), /– web-tools/);
});

test("folding extensions keeps a package's entries stacked and reports raw hidden entries", () => {
	const grouped = Array.from({ length: 18 }, (_, i) => `owner/package:x${String(i + 1).padStart(2, "0")}`);
	const local = Array.from({ length: 95 }, (_, i) => `local-long-extension-${i}`);
	const text = renderStartupResources(80, { Extensions: [...grouped, ...local] }, theme, undefined, 30).map(plain).join("\n");
	assert.match(text, /owner\/package\s*$/m);
	assert.match(text, /– x01/);
	assert.match(text, /\bx18\b/);
	assert.equal([...text.matchAll(/\bx\d{2}\b/g)].length, grouped.length);
	const shownLocals = [...text.matchAll(/\blocal-long-extension-\d+\b/g)].length;
	assert.ok(shownLocals < local.length);
	assert.equal(Number(text.match(/… \+(\d+) more/)?.[1]), local.length - shownLocals);
});

test("a 115×30 startup can show both complete lists and the original-size portrait", () => {
	const resources = {
		Context: ["~/.pi/agent/AGENTS.md"],
		Skills: ["council-mode", "ego-browser", "ego-reach", "grilling", "impeccable", "pi-subagents", "prototype", "skill-creator"],
		Prompts: ["/council", "/gather-context-and-clarify", "/parallel-cleanup", "/parallel-research", "/parallel-review", "/review-loop"],
		Extensions: ["done-bell.ts", "@estebanforge/pi-rtk-optimizer", "feynmannoy/ffill:guard", "feynmannoy/ffill:ui", "feynmannoy/ffill:web-tools", "pi-subagents:bundle"],
	};
	const rows = renderStartupResources(115, resources, theme, "ctrl+o · full resources and shortcuts", 24);
	const text = rows.map(plain).join("\n");
	assert.ok(rows.length <= 24);
	const art = rows.map(plain).map((line) => line.match(/[\u2800-\u28ff]+/)?.[0]).filter((line) => line !== undefined);
	assert.equal(art.length, 14);
	assert.ok(art.every((line) => visibleWidth(line) === 30));
	assert.match(art[0], /^⣇⣿⠘⣿/);
	assert.match(text, /skill-creator/);
	assert.match(text, /• feynmannoy\/ffill\s*$/m);
	assert.match(text, /– guard/);
	assert.match(text, /– ui/);
	assert.match(text, /web-tools/);
	assert.doesNotMatch(text, /… \+\d+ more/);
});

test("only the section with the most entries goes double-column when both rails are needed", () => {
	const short = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);
	const base = { Context: short("~/ctx", 7), Prompts: short("/cmd", 7), Skills: short("skill", 7), Extensions: short("ext", 7) };
	for (const [key, prefix] of [["Context", "~/ctx"], ["Prompts", "/cmd"], ["Skills", "skill"], ["Extensions", "ext"]] as const) {
		const resources = { ...base, [key]: short(prefix, 20) };
		const rows = renderStartupResources(156, resources, theme, undefined, 23).map(plain);
		assert.ok(rows.length <= 23);
		for (const [section, items] of Object.entries(resources)) {
			const label = items[0].replace(/\d+$/, "");
			const count = Math.max(...rows.map((line) => line.split(`• ${label}`).length - 1));
			assert.equal(count, section === key ? 2 : 1, `packing ${section} when ${key} has the most entries`);
		}
		assert.doesNotMatch(rows.join("\n"), /… \+\d+ more/);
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
	const chat = new Container();
	doc.addChild(chat);
	const root = new Container();
	root.addChild(doc);
	const section = expandable("[Extensions]\n  owner/package:guard, owner/package:ui");
	const warning = expandable("[Extension issues]\n  keep this warning");
	return { root, panel, owner, header, section, warning, chat };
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
	assert.match(composed, /owner\/package\s*$/m);
	assert.match(composed, /– guard[\s\S]*– ui/);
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

test("the expand hint stays pinned through a toggle on the fullscreen welcome page, not in chat", (t) => {
	const originalKeybindings = getKeybindings();
	setKeybindings(new KeybindingsManager({ "app.tools.expand": { defaultKeys: "ctrl+o", description: "Expand resources" } }));
	t.after(() => setKeybindings(originalKeybindings));
	const { root, panel, header, section, warning, chat } = fixture();
	const tui = Object.assign(root, { mode: "fullscreen" as "fullscreen" | "regular", terminal: { rows: 36 } });
	panel.addChild(section);
	panel.addChild(warning);
	attachStartupResources(tui, theme);
	const hintIndex = () => root.render(120).findIndex((line) => line.includes("full resources and shortcuts"));
	assert.equal(hintIndex(), 27);
	assert.match(plain(root.render(120)[hintIndex()]), /^ctrl\+o ·/);
	assert.ok(root.render(120).findIndex((line) => line.includes("keep this warning")) < hintIndex());
	tui.terminal.rows = 42;
	assert.equal(hintIndex(), 33);
	for (const rows of [0, 1, 2, 3, 0, 0]) root.addChild(new Spacer(rows));
	const beforeToggle = hintIndex();
	assert.equal(beforeToggle, 31);
	class ThemedText {
		text = "Tool output: expanded";
		render() { return [` ${this.text}`]; }
		invalidate() {}
	}
	const notice = new ThemedText();
	header.state.expanded = true;
	chat.addChild(new Spacer(1));
	chat.addChild(notice);
	assert.equal(hintIndex(), -1);
	header.state.expanded = false;
	notice.text = "Tool output: collapsed";
	assert.equal(hintIndex(), beforeToggle);
	assert.equal(plain(root.render(120)[beforeToggle + 1]), "");
	assert.match(plain(root.render(120)[beforeToggle + 2]), /Tool output: collapsed/);
	chat.addChild({ render: () => ["A chat message"], invalidate() {} });
	assert.ok(hintIndex() < 28);
	chat.clear();
	tui.mode = "regular";
	assert.ok(hintIndex() < 28);
});

test("model and thinking notices keep the hint pinned on the welcome page", (t) => {
	const originalKeybindings = getKeybindings();
	setKeybindings(new KeybindingsManager({ "app.tools.expand": { defaultKeys: "ctrl+o", description: "Expand resources" } }));
	t.after(() => setKeybindings(originalKeybindings));
	const { root, panel, section, warning, chat } = fixture();
	const tui = Object.assign(root, { mode: "fullscreen" as "fullscreen" | "regular", terminal: { rows: 36 } });
	panel.addChild(section);
	panel.addChild(warning);
	attachStartupResources(tui, theme);
	const hintIndex = () => root.render(120).findIndex((line) => line.includes("full resources and shortcuts"));
	const pinned = hintIndex();
	assert.match(plain(root.render(120)[pinned]), /^ctrl\+o ·/);
	// Pi 1.8 mounts the six dock components after the document.
	for (const rows of [0, 1, 2, 3, 0, 0]) root.addChild(new Spacer(rows));
	const beforeNotice = hintIndex();
	class ThemedText {
		text: string;
		constructor(text: string) { this.text = text; }
		render() { return [` ${this.text}`]; }
		invalidate() {}
	}
	chat.addChild(new Spacer(1));
	chat.addChild(new ThemedText("Model: deepseek-flash"));
	assert.equal(hintIndex(), beforeNotice);
	assert.equal(plain(root.render(120)[beforeNotice + 1]), "");
	assert.match(plain(root.render(120)[beforeNotice + 2]), /Model: deepseek-flash/);
	// A notice taller than the reserved slack shrinks the resources instead of
	// pushing the hint past the viewport.
	chat.clear();
	chat.addChild(new Spacer(1));
	chat.addChild(new ThemedText("Thinking level: high"));
	chat.addChild(new Spacer(1));
	chat.addChild(new ThemedText("Model: deepseek-flash"));
	const tall = root.render(120).map(plain);
	assert.ok(tall.length <= 36, `rendered ${tall.length} rows into a 36-row terminal`);
	assert.match(tall[hintIndex()], /^ctrl\+o ·/);
	assert.ok(hintIndex() < beforeNotice, "a tall notice must shrink the resources, not push the hint");
	assert.ok(tall.findIndex((line) => /Thinking level: high/.test(line)) > hintIndex());
	assert.ok(tall.findIndex((line) => /Model: deepseek-flash/.test(line)) > hintIndex());
	// Real conversation output is not a notice.
	chat.addChild({ render: () => ["A chat message"], invalidate() {} });
	assert.ok(hintIndex() < beforeNotice);
});

test("bridge leaves unfamiliar resource layouts alone", () => {
	const { root, panel, section } = fixture();
	section.build = () => "[Extensions]\nresource rows changed";
	panel.addChild(section);
	const before = root.render(96);
	attachStartupResources(root, theme);
	assert.deepEqual(root.render(96), before);
});
