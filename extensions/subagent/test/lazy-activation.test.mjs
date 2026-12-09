/**
 * 委派默认不占上下文：工具注册为未激活，代理目录只在 /subagent 打开后才注入。
 * 这个文件单独维护一份最小宿主壳，因为 test/index.test.mjs 里的旧壳还没跟上
 * registerShortcut / setActiveTools。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import registerSubagentExtension from "../index.ts";

function createHarness(activeTools = []) {
  const handlers = new Map();
  const tools = new Map();
  const commands = new Map();
  const notifications = [];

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
    registerShortcut() {},
    getActiveTools() {
      return [...activeTools];
    },
    setActiveTools(names) {
      activeTools.length = 0;
      activeTools.push(...names);
    },
  };

  registerSubagentExtension(pi);
  return { handlers, tools, commands, notifications, activeTools };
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

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-lazy-"));
  const agents = path.join(dir, "agents");
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(
    path.join(agents, "worker.md"),
    "---\nname: worker\ndescription: worker description\n---\n\nYou are worker.\n",
  );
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

const sections = () => ({ other: "Keep me" });

test("the subagent tool is registered inactive and injects no catalog until /subagent-toggle", async (t) => {
  const dir = workspace(t);
  const harness = createHarness();
  const ctx = createContext(dir);
  await harness.handlers.get("session_start")[0]({}, ctx);

  assert.equal(harness.tools.get("subagent").defaultActive, false);
  assert.deepEqual([...harness.commands.keys()].sort(), ["subagent-toggle", "subagents"]);
  assert.deepEqual(harness.activeTools, []);

  // 未激活：既不声明工具，也不给系统提示加目录。
  const off = sections();
  const event = { systemPrompt: "base", systemPromptOptions: { sections: off } };
  assert.equal(await harness.handlers.get("before_agent_start")[0](event, ctx), undefined);
  assert.deepEqual(off, { other: "Keep me" });
  assert.equal(event.systemPrompt, "base");

  // /subagent 打开：工具进入活动集，下一轮注入目录。
  await harness.commands.get("subagent-toggle").handler("", ctx);
  assert.deepEqual(harness.activeTools, ["subagent"]);
  const on = sections();
  assert.equal(
    await harness.handlers.get("before_agent_start")[0]({ systemPrompt: "base", systemPromptOptions: { sections: on } }, ctx),
    undefined,
  );
  assert.equal(on.subagents, "- **worker**: worker description");
  assert.match(ctx.ui.messages.at(-1).message, /Subagent delegation on \(1 agents: worker\)/);
});

test("/subagent-toggle off removes the tool and stops injecting the catalog", async (t) => {
  const dir = workspace(t);
  const harness = createHarness(["read", "subagent"]);
  const ctx = createContext(dir);
  await harness.handlers.get("session_start")[0]({}, ctx);

  await harness.commands.get("subagent-toggle").handler(" off ", ctx);
  assert.deepEqual(harness.activeTools, ["read"]);
  assert.match(ctx.ui.messages.at(-1).message, /delegation off/i);

  const off = sections();
  assert.equal(
    await harness.handlers.get("before_agent_start")[0]({ systemPrompt: "base", systemPromptOptions: { sections: off } }, ctx),
    undefined,
  );
  assert.deepEqual(off, { other: "Keep me" });

  await harness.commands.get("subagent-toggle").handler("off", ctx);
  assert.match(ctx.ui.messages.at(-1).message, /already off/);
});

test("other /subagent-toggle arguments report state without touching the tool set", async (t) => {
  const dir = workspace(t);
  const harness = createHarness(["bash"]);
  const ctx = createContext(dir);
  for (const handler of harness.handlers.get("session_start")) await handler({}, ctx);

  await harness.commands.get("subagent-toggle").handler("bogus", ctx);
  assert.deepEqual(harness.activeTools, ["bash"]);
  assert.match(ctx.ui.messages.at(-1).message, /Usage: \/subagent-toggle \[on\|off\]\. Delegation is off \(1 agents\)\./);

  await harness.commands.get("subagent-toggle").handler("on", ctx);
  assert.deepEqual(harness.activeTools, ["bash", "subagent"]);
  await harness.commands.get("subagent-toggle").handler("", ctx);
  assert.deepEqual(harness.activeTools, ["bash", "subagent"]);
  assert.match(ctx.ui.messages.at(-1).message, /already on \(1 agents: worker\)/);
});

test("a disabled deny policy keeps the tool out of the active set", async (t) => {
  const dir = workspace(t);
  process.env.PI_SUBAGENT_DENY_AGENTS = '{"worker": true}';
  const harness = createHarness();
  const ctx = createContext(dir);
  await harness.handlers.get("session_start")[0]({}, ctx);

  await harness.commands.get("subagent-toggle").handler("on", ctx);
  assert.deepEqual(harness.activeTools, []);
  assert.match(ctx.ui.messages.at(-1).message, /Invalid PI_SUBAGENT_DENY_AGENTS/);
});
