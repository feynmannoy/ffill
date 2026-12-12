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

test("Prompts sit below Skills when the left rail fits, with or without Extensions", () => {
	for (const width of [58, 104, 156]) {
		for (const resources of [data, { ...data, Extensions: [] }]) {
			const rows = renderStartupResources(width, resources, theme).map(plain);
			const row = (name: string) => rows.findIndex((line) => line.includes(`[${name}]`));
			assert.ok(row("Skills") >= 0);
			assert.ok(row("Prompts") > row("Skills"));
			assert.equal(rows[row("Prompts")].indexOf("[Prompts]"), rows[row("Skills")].indexOf("[Skills]"));
			if (width < 84 && resources.Extensions.length) assert.ok(row("Extensions") > row("Prompts"));
		}
	}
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

test("skills, prompts and extension groups fill each column before opening the next", () => {
	const items = Array.from({ length: 12 }, (_, i) => `item${String(i + 1).padStart(2, "0")}`);
	for (const [key, prefix] of [["Skills", ""], ["Prompts", "/"], ["Extensions", ""], ["Extensions", "@x/"], ["Extensions", "~/"]] as const) {
		const resources = { [key]: items.map((item) => prefix + item) };
		const overhead = key === "Extensions" ? 19 : 18;
		const itemRows = (space: number, width = 60) => renderStartupResources(width, resources, theme, undefined, overhead + space).map(plain).filter((line) => line.includes("•"));
		const names = (line: string) => line.match(/item\d+/g);
		assert.deepEqual(itemRows(12).map(names), items.map((item) => [item]));
		assert.deepEqual(itemRows(7).map(names), items.slice(0, 7).map((item, i) => [item, ...items.slice(i + 7, i + 8)]));
		assert.deepEqual(itemRows(5).map(names), items.slice(0, 5).map((item, i) => [item, items[i + 5], ...items.slice(i + 10, i + 11)]));
	}
	const resources = { Skills: items };
	const spaces = (width: number) => plain(renderStartupResources(width, resources, theme, undefined, 23).find((line) => line.includes("item01"))!).match(/item01( +)•/)?.[1].length;
	assert.equal(spaces(34), 2);
	assert.equal(spaces(60), 5);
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

test("many skills get their own column and use three mini-columns before folding", () => {
	const resources = {
		Context: ["~/AGENTS.md"],
		Skills: Array.from({ length: 53 }, (_, i) => `skill-${String(i + 1).padStart(2, "0")}`),
		Prompts: ["/review"],
		Extensions: ["ui", "guard"],
	};
	const hint = "ctrl+o · full resources and shortcuts";
	const tall = renderStartupResources(156, resources, theme, hint, 38).map(plain);
	const heading = tall.find((line) => line.includes("[Skills]"))!;
	const prompt = tall.find((line) => line.includes("[Prompts]"))!;
	assert.equal(prompt.indexOf("[Prompts]"), heading.indexOf("[Skills]"));
	assert.ok(tall.indexOf(prompt) > tall.indexOf(heading));
	assert.ok(tall.some((line) => /skill-01 +• skill-\d+\b/.test(line)));
	assert.ok(tall.every((line) => (line.match(/• skill-/g)?.length ?? 0) <= 2));
	assert.doesNotMatch(tall.join("\n"), /… \+\d+ more/);
	const shortRows = renderStartupResources(156, resources, theme, hint, 21).map(plain);
	const shortPrompt = shortRows.findIndex((line) => line.includes("[Prompts]"));
	const shortExtension = shortRows.findIndex((line) => line.includes("[Extensions]"));
	assert.ok(shortPrompt >= 0 && shortPrompt < shortExtension);
	const rightColumn = shortRows[shortPrompt].indexOf("[Prompts]");
	assert.equal(rightColumn, shortRows[shortExtension].indexOf("[Extensions]"));
	assert.ok(rightColumn > shortRows[0].indexOf("[Skills]"));
	const short = shortRows.join("\n");
	const shown = [...short.matchAll(/skill-\d+/g)].length;
	assert.equal(shown, 48);
	assert.deepEqual([...short.matchAll(/… \+(\d+) more/g)].map((m) => Number(m[1])), [53 - shown]);
	assert.match(short, /\/review/);
	assert.match(short, /• ui/);
});

test("an overfull left column does not force extensions to fold", () => {
	const resources = {
		Skills: ["prototype", "impeccable", "ego-browser", "ego-reach", "grilling"],
		Context: Array.from({ length: 30 }, (_, i) => `~/workspace-${i}/AGENTS.md`),
		Prompts: ["/review"],
		Extensions: ["@example/extension-one", "@example/extension-two"],
	};
	const text = renderStartupResources(115, resources, theme, undefined, 20).map(plain).join("\n");
	assert.match(text, /… \+5 more/);
	assert.match(text, /@example\/extension-one/);
	assert.match(text, /@example\/extension-two/);
	assert.match(text, /\/review/);
	assert.equal([...text.matchAll(/… \+\d+ more/g)].length, 1);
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
