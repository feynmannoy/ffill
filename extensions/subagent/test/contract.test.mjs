import test from "node:test";
import assert from "node:assert/strict";
import {
  CALL_FIELDS,
  formatAvailableSubagentsPrompt,
  formatSubagentToolDescription,
} from "../contract.ts";

const root = { currentDepth: 0, maxDepth: 3, preventCycles: true, ancestorAgentStack: [] };
const review = { name: "review", description: "Review code changes", source: "user", inactivityTimeout: 45 };

test("tool description covers delegation choices without duplicating the schema or recovery manual", () => {
  const text = formatSubagentToolDescription();
  assert.ok(text.length <= 400);
  assert.match(text, /`calls`.*isolated Pi processes.*parallel/);
  assert.match(text, /`prompt` is sent verbatim/);
  assert.match(text, /concurrent calls.*same resolved `session`.*handle \+ agent \+ cwd/);
  assert.match(text, /Omit `initialContext` to use the role default.*"empty".*"parent".*history and authority/);
  assert.doesNotMatch(text, /Fields:|Example:|lock directory|--no-session|confirmProjectAgents/);
  for (const fieldDoc of Object.values(CALL_FIELDS)) assert.ok(!text.includes(fieldDoc));
});

test("root user catalog contains only routing descriptions, preferences and explicit hints", () => {
  const agents = [review, ...["ephemeral", "persistent", "either"].map(preference => ({
    ...review, name: preference, sessionPreference: preference,
  })), { ...review, name: "hint-only", sessionHint: "Use a named session\nfor follow-up reviews." }];
  const text = formatAvailableSubagentsPrompt(agents, root);
  assert.equal(text, [
    "- **review**: Review code changes",
    "- **ephemeral** (ephemeral): Review code changes",
    "- **persistent** (persistent): Review code changes",
    "- **either** (either): Review code changes",
    "- **hint-only**: Review code changes",
    "  Session hint: Use a named session for follow-up reviews.",
  ].join("\n"));
});

test("the catalog calls out roles that start with parent history by default", () => {
  const planner = { ...review, name: "planner", defaultInitialContext: "parent" };
  const isolated = { ...review, defaultInitialContext: "empty" };
  const text = formatAvailableSubagentsPrompt([planner, isolated], root);
  assert.match(text, /^- \*\*planner\*\* \(initialContext defaults to "parent"\): /m);
  assert.match(text, /^- \*\*review\*\*: /m);
});

test("the catalog keeps the trigger clause instead of the full role prose", () => {
  const verbose = {
    ...review,
    name: "planner",
    description: "Read-only planning and design. Turns a requirement into a dependency-ordered plan. Use when work spans multiple files, or a decision needs trade-offs before any edit starts.",
  };
  assert.equal(
    formatAvailableSubagentsPrompt([verbose], root),
    "- **planner**: Use when work spans multiple files, or a decision needs trade-offs before any edit starts.",
  );

  // No trigger sentence: fall back to the opening sentence.
  const opening = { ...review, name: "reader", description: "Reads files. Returns every symbol and call path with line evidence." };
  assert.equal(formatAvailableSubagentsPrompt([opening], root), "- **reader**: Reads files.");

  // A long first sentence is capped at a word boundary.
  const capped = { ...review, name: "reader", description: `Reads ${"very long words ".repeat(20)}end.` };
  const cappedLine = formatAvailableSubagentsPrompt([capped], root);
  assert.ok(cappedLine.length <= "- **reader**: ".length + 160, cappedLine);
  assert.match(cappedLine, /…$/);

  // Hints stay, but a long one is capped so one agent cannot dominate the catalog.
  const hinted = { ...review, name: "hinted", sessionHint: `Prefer a named session. ${"Keep reusing the same handle. ".repeat(10)}` };
  const hintLine = formatAvailableSubagentsPrompt([hinted], root).split("\n")[1];
  assert.match(hintLine, /^ {2}Session hint: Prefer a named session\. /);
  assert.ok(hintLine.length <= "  Session hint: ".length + 120, hintLine);
  assert.match(hintLine, /…$/);
});

test("source tags and override notes describe only sources visible in the catalog", () => {
  const project = { ...review, source: "project" };
  const local = { ...project, name: "helper", localOwner: { name: "review" } };
  const render = (...agents) => formatAvailableSubagentsPrompt(agents, root);
  assert.match(render(project), /\*\*review\*\* \(project\): Review code changes\nProject agents override/);
  assert.doesNotMatch(render(project), /local/i);
  assert.match(render(local), /\*\*helper\*\* \(local to review\): Review code changes\nLocal workers override/);
  assert.doesNotMatch(render(local), /project/i);
  assert.match(render(project, local), /Project agents override.*Local workers override/);
});

test("nested catalog adds one guard line with depth, cycle setting and stack", () => {
  for (const preventCycles of [true, false]) {
    const text = formatAvailableSubagentsPrompt([review], {
      ...root, currentDepth: 2, preventCycles, ancestorAgentStack: ["explore", "review"],
    });
    assert.deepEqual(text.split("\n").slice(1), [
      `Delegation depth 2/3; cycle prevention ${preventCycles ? "on" : "off"}; stack: explore -> review.`,
    ]);
  }
});
