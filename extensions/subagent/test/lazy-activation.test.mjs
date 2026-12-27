/**
 * 委派默认不声明工具与清单；手动开关与模型按需加载共用工具 loadout。
 * 这个文件单独维护一份最小宿主壳，因为 test/index.test.mjs 里的旧壳还没跟上
 * registerShortcut / setActiveTools。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { discoverEffectiveAgentsWithStarter } from "../agents.ts";
import registerSubagentExtension from "../index.ts";

function createHarness(activeTools = []) {
  const handlers = new Map();
  const tools = new Map();
  const commands = new Map();
  const notifications = [];
  const shortcuts = new Map();

  const pi = {
    registerFlag() {},
    getFlag() {
      return undefined;
    },
    on(event, handler) {
      const eventHandlers = handlers.get(event) ?? [];
      eventHandlers.push(handler);
      handlers.set(event, eventHandlers);
    },
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
    registerCommand(name, definition) {
      commands.set(name, definition);
    },
    registerShortcut(key, definition) {
      shortcuts.set(key, definition);
    },
    getAllTools() {
      return [...tools.values()];
    },
    getActiveTools() {
      return [...activeTools];
    },
    setActiveTools(names) {
      activeTools.length = 0;
      activeTools.push(...names);
    },
  };

  registerSubagentExtension(pi);
  return { handlers, tools, commands, notifications, activeTools, shortcuts };
}

function createContext(cwd) {
  return {
    cwd,
    hasUI: true,
    isProjectTrusted: () => false,
    ui: {
      notify(message, level) {
        this.messages.push({ message, level });
      },
      messages: [],
      theme: { fg: (_color, text) => text },
    },
    sessionManager: {
      getHeader: () => ({ type: "session", version: 3, id: "parent", cwd }),
      getBranch: () => [],
      getSessionId: () => "parent-session",
      getSessionDir: () => path.join(cwd, ".sessions"),
      getSessionFile: () => undefined,
    },
  };
}

function workspace(t, withWorker = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-lazy-"));
  if (withWorker) writeRole(path.join(dir, "agents"), "worker", "worker description");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const previousDeny = process.env.PI_SUBAGENT_DENY_AGENTS;
  delete process.env.PI_SUBAGENT_DENY_AGENTS;
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    if (previousDeny === undefined) delete process.env.PI_SUBAGENT_DENY_AGENTS;
    else process.env.PI_SUBAGENT_DENY_AGENTS = previousDeny;
  });
  return dir;
}

function writeRole(directory, name, description) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${name}.md`);
  fs.writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n---\nYou are ${name}.\n`);
  return file;
}

const bundledNames = ["code-reviewer", "explore", "planner", "researcher", "tester"];
const sections = () => ({ other: "Keep me" });
const catalogDescription = (harness) => harness.tools.get("subagent").prepareLoadout()?.descriptions.subagent;

test("bundled roles work without user files; trusted project and user definitions override them", async (t) => {
  const dir = workspace(t, false);
  const userDir = path.join(dir, "agents");
  const project = path.join(dir, "project");
  const projectDir = path.join(project, ".pi", "agents");
  const harness = createHarness();
  const ctx = createContext(dir);
  await harness.handlers.get("session_start")[0]({}, ctx);
  assert.deepEqual(harness.activeTools, []);
  assert.equal(fs.existsSync(userDir), false, "bundled roles make a personal starter unnecessary");
  await harness.commands.get("subagent").handler("", ctx);
  assert.deepEqual(harness.activeTools, ["subagent"]);
  assert.deepEqual([...catalogDescription(harness).matchAll(/^- \*\*([^*]+)\*\*/gm)].map(match => match[1]), bundledNames);

  const catalog = (trusted = false) => discoverEffectiveAgentsWithStarter(project, trusted, undefined);
  const initial = catalog();
  assert.equal(initial.createdAgentPath, null);
  assert.deepEqual(initial.discovery.agents.map(agent => agent.name), bundledNames);
  for (const agent of initial.discovery.agents) {
    assert.equal(agent.filePath, fileURLToPath(new URL(`../roles/${agent.name}.md`, import.meta.url)));
    assert.equal(agent.model, undefined, "packaged roles should inherit the parent's model");
  }
  const user = writeRole(userDir, "explore", "personal explorer");
  const local = writeRole(projectDir, "explore", "project explorer");
  const explore = (trusted) => catalog(trusted).discovery.agents.filter(agent => agent.name === "explore").map(agent => agent.filePath);
  assert.deepEqual(explore(false), [user]);
  assert.deepEqual(explore(true), [local]);
});

test("the subagent tool is registered inactive and injects no catalog until /subagent", async (t) => {
  const dir = workspace(t);
  const harness = createHarness();
  const ctx = createContext(dir);
  await harness.handlers.get("session_start")[0]({}, ctx);

  assert.equal(harness.tools.get("subagent").defaultActive, false);
  assert.equal(harness.tools.get("subagent").exposure, "deferred");
  assert.doesNotMatch(harness.tools.get("subagent").description, /worker description/);
  assert.deepEqual([...harness.commands.keys()].sort(), ["subagent", "subagent-list"]);
  assert.deepEqual(harness.activeTools, []);

  // 未激活：既不声明工具，也不给系统提示加目录。
  const off = sections();
  const event = { systemPrompt: "base", systemPromptOptions: { sections: off } };
  assert.equal(await harness.handlers.get("before_agent_start")[0](event, ctx), undefined);
  assert.deepEqual(off, { other: "Keep me" });
  assert.equal(event.systemPrompt, "base");

  // /subagent：工具进入活动集，清单随工具声明提供。
  await harness.commands.get("subagent").handler("", ctx);
  assert.deepEqual(harness.activeTools, ["subagent"]);
  assert.match(catalogDescription(harness), /^- \*\*worker\*\*: worker description$/m);
  assert.match(ctx.ui.messages.at(-1).message, /Subagent delegation on \(6 agents: .*worker\)/);
});

test("/subagent again turns delegation off and stops the catalog", async (t) => {
  const dir = workspace(t);
  const harness = createHarness(["read", "subagent"]);
  const ctx = createContext(dir);
  await harness.handlers.get("session_start")[0]({}, ctx);

  await harness.commands.get("subagent").handler("", ctx);
  assert.deepEqual(harness.activeTools, ["read"]);
  assert.equal(harness.tools.get("subagent").exposure, "hidden");
  const blocked = await harness.tools.get("subagent").execute("stale-call", {}, undefined, undefined, ctx);
  assert.match(blocked.content[0].text, /delegation is disabled/);
  assert.match(ctx.ui.messages.at(-1).message, /delegation off/i);

  const off = sections();
  assert.equal(
    await harness.handlers.get("before_agent_start")[0]({ systemPrompt: "base", systemPromptOptions: { sections: off } }, ctx),
    undefined,
  );
  assert.deepEqual(off, { other: "Keep me" });

  await harness.commands.get("subagent").handler("", ctx);
  assert.deepEqual(harness.activeTools, ["read", "subagent"]);
  assert.equal(harness.tools.get("subagent").exposure, "deferred");
  assert.match(ctx.ui.messages.at(-1).message, /delegation on \(6 agents: .*worker\)/);
});

test("stray arguments are ignored and the panel never disturbs the tool set", async (t) => {
  const dir = workspace(t);
  const harness = createHarness(["bash"]);
  const ctx = createContext(dir);
  for (const handler of harness.handlers.get("session_start")) await handler({}, ctx);

  await harness.commands.get("subagent").handler("bogus", ctx);
  assert.deepEqual(harness.activeTools, ["bash", "subagent"]);
  await harness.commands.get("subagent").handler("", ctx);
  assert.deepEqual(harness.activeTools, ["bash"]);

  await harness.commands.get("subagent-list").handler("", ctx);
  assert.deepEqual(harness.activeTools, ["bash"]);
  assert.match(ctx.ui.messages.at(-1).message, /No subagent runs in this session yet\./);
});

test("the panel registers Ctrl+P only after Pi's bindings are released", async (t) => {
  const dir = workspace(t);
  const ctx = createContext(dir);
  const blocked = createHarness();
  assert.equal(blocked.shortcuts.size, 0);
  await blocked.commands.get("subagent-list").handler("", ctx);
  assert.match(ctx.ui.messages.at(-1).message, /No subagent runs/);

  fs.writeFileSync(path.join(dir, "keybindings.json"), JSON.stringify({
    "app.model.cycleForward": [],
    "app.session.togglePath": [],
    "app.models.toggleProvider": [],
  }));
  const released = createHarness();
  assert.deepEqual([...released.shortcuts.keys()], ["ctrl+p"]);
  await released.shortcuts.get("ctrl+p").handler(ctx);
  assert.match(ctx.ui.messages.at(-1).message, /No subagent runs/);
});

test("a disabled deny policy keeps the tool out of the active set", async (t) => {
  const dir = workspace(t);
  process.env.PI_SUBAGENT_DENY_AGENTS = '{"worker": true}';
  const harness = createHarness();
  const ctx = createContext(dir);
  await harness.handlers.get("session_start")[0]({}, ctx);

  await harness.commands.get("subagent").handler("", ctx);
  assert.deepEqual(harness.activeTools, []);
  assert.match(ctx.ui.messages.at(-1).message, /Invalid PI_SUBAGENT_DENY_AGENTS/);
});
