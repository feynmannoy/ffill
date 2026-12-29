import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createAssistantMessageEventStream, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import {
  createAgentSession, createToolSearchExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import registerSubagent from "../index.ts";

async function startFixture(t, { settings, persistent = false, ...sessionOptions } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-model-activation-"));
  const env = { PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: "1", DELEGATION_TEST_LOG: path.join(cwd, "child.jsonl") };
  const previousEnv = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [name, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  const requests = [];
  const replies = [];
  const settingsManager = SettingsManager.inMemory(settings);
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir: cwd, settingsManager, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
    extensionFactories: [createToolSearchExtension(), registerSubagent, (pi) => pi.registerProvider("test", {
      api: "fixture",
      baseUrl: "https://invalid.invalid",
      apiKey: "fixture",
      models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 4096 }],
      streamSimple(model, context) {
        requests.push({ tools: getCurrentTools(context.messages), prompt: getCurrentSystemPrompt(context.messages), messages: context.messages });
        const call = replies.shift();
        const output = { role: "assistant", api: model.api, provider: model.provider, model: model.id,
          content: call ? [{ type: "toolCall", ...call }] : [{ type: "text", text: "done" }],
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: call ? "toolUse" : "stop", timestamp: Date.now() };
        const stream = createAssistantMessageEventStream();
        stream.push({ type: "done", reason: output.stopReason, message: output });
        stream.end();
        return stream;
      },
    })],
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(cwd, "auth.json"), modelsPath: path.join(cwd, "models.json") });
  const sessionManager = persistent ? SessionManager.create(cwd, path.join(cwd, "sessions")) : SessionManager.inMemory(cwd);
  const { session } = await createAgentSession({ cwd, resourceLoader, settingsManager, modelRuntime, sessionManager, ...sessionOptions });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  await modelRuntime.setRuntimeApiKey("test", "fixture");
  await session.setModel(modelRuntime.getModel("test", "fixture"));
  return { cwd, session, requests, replies };
}

test("role context defaults seed only new child conversations and allow explicit overrides", async (t) => {
  const { cwd, session, requests, replies } = await startFixture(t, { persistent: true, tools: ["subagent"] });
  fs.mkdirSync(path.join(cwd, "extensions"));
  fs.copyFileSync(new URL("./fixtures/delegation-provider.ts", import.meta.url), path.join(cwd, "extensions", "delegation-provider.ts"));
  const call = (agent, tag, options = {}) => ({
    agent, prompt: JSON.stringify({ tag }), model: "delegation-test/deterministic", timeout: 10, ...options,
  });
  const delegate = async (id, text, calls) => {
    replies.push({ id, name: "subagent", arguments: { calls } });
    await session.prompt(text);
    const result = requests.at(-1).messages.findLast(message => message.role === "toolResult");
    assert.equal(result?.toolName, "subagent");
    assert.equal(result?.isError, false, result?.content[0].text);
  };
  const firstParent = "Parent requirement: keep the interface stable.";
  const secondParent = "Parent follow-up: preserve legacy defaults.";
  await delegate("first", firstParent, [
    call("planner", "default-parent"),
    call("planner", "override-empty", { initialContext: "empty" }),
    call("tester", "fallback-empty"),
    call("planner", "named-first", { session: "plan", initialContext: "empty" }),
  ]);
  await delegate("second", secondParent, [call("planner", "named-resume", { session: "plan" })]);

  const records = fs.readFileSync(path.join(cwd, "child.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const users = tag => records.find(record => record.kind === "request" && record.tag === tag).contextMessages
    .filter(message => message.role === "user")
    .map(message => typeof message.content === "string" ? message.content
      : message.content.filter(block => block.type === "text").map(block => block.text).join(""));
  const childPrompt = tag => JSON.stringify({ tag });
  assert.deepEqual(users("default-parent"), [firstParent, childPrompt("default-parent")]);
  for (const tag of ["override-empty", "fallback-empty", "named-first"]) {
    assert.deepEqual(users(tag), [childPrompt(tag)]);
  }
  assert.deepEqual(users("named-resume"), [childPrompt("named-first"), childPrompt("named-resume")]);
});

test("Pi can discover the subagent and expose its current catalog without a second user prompt", async (t) => {
  const { cwd, session, requests, replies } = await startFixture(t, { tools: ["+tool_search"] });
  await session.prompt("Say hello");
  assert.equal(requests.length, 1);
  assert.ok(requests[0].tools.some((tool) => tool.name === "tool_search"));
  assert.match(requests[0].prompt ?? "", /tool_search with query "subagent"/);
  assert.equal(requests[0].tools.some((tool) => tool.name === "subagent"), false);
  assert.doesNotMatch(requests[0].prompt ?? "", /\*\*planner\*\*/);

  fs.mkdirSync(path.join(cwd, "agents"));
  fs.writeFileSync(path.join(cwd, "agents", "late-role.md"), "---\nname: late-role\ndescription: Added after startup\n---\nA late fixture.\n");
  fs.mkdirSync(path.join(cwd, "extensions"));
  fs.copyFileSync(new URL("./fixtures/delegation-provider.ts", import.meta.url), path.join(cwd, "extensions", "delegation-provider.ts"));
  const search = (id) => ({ id, name: "tool_search", arguments: { query: "subagent" } });
  replies.push(search("search"), {
    id: "delegate", name: "subagent",
    arguments: { calls: [{ agent: "planner", prompt: '{"tag":"model-loaded-child"}', model: "delegation-test/deterministic", timeout: 10 }] },
  });
  await session.prompt("Delegate this task");
  assert.equal(requests.length, 4);
  assert.equal(requests[1].tools.some((tool) => tool.name === "subagent"), false);
  const loaded = requests[2].tools.find((tool) => tool.name === "subagent");
  assert.match(loaded?.description ?? "", /\*\*planner\*\*/);
  assert.match(loaded?.description ?? "", /\*\*late-role\*\*/);
  const result = requests[3].messages.findLast((message) => message.role === "toolResult");
  assert.equal(result?.toolName, "subagent");
  assert.equal(result?.isError, false, result?.content[0].text);
  assert.match(result?.content[0].text ?? "", /fixture:model-loaded-child/);

  await session.prompt("/subagent");
  replies.push(search("search-while-off"));
  await session.prompt("Try to load delegation again");
  assert.equal(requests.length, 6);
  for (const request of requests.slice(4)) {
    assert.equal(request.tools.some((tool) => tool.name === "subagent"), false);
    assert.doesNotMatch(request.prompt ?? "", /tool_search with query "subagent"/);
  }
  assert.match(requests[5].messages.findLast((message) => message.role === "toolResult")?.content[0].text ?? "", /No matching tools found/);

  const sessionId = session.sessionId;
  await session.reload();
  assert.equal(session.sessionId, sessionId);
  assert.equal(session.getAllTools().find((tool) => tool.name === "subagent")?.exposure, "hidden");
  assert.equal(session.getCallableToolNames().includes("subagent"), false);
  replies.push(search("search-after-reload"));
  await session.prompt("Try to load delegation after reload");
  assert.match(requests.at(-1).messages.findLast((message) => message.role === "toolResult")?.content[0].text ?? "", /No matching tools found/);
  assert.doesNotMatch(requests.at(-1).prompt ?? "", /tool_search with query "subagent"/);

  await session.prompt("/subagent");
  await session.prompt("Delegation is available again");
  assert.match(requests.at(-1).tools.find((tool) => tool.name === "subagent")?.description ?? "", /\*\*planner\*\*/);
});

test("an excluded subagent is not advertised even when tool_search is enabled", async (t) => {
  const { session, requests } = await startFixture(t, { tools: ["+tool_search"], excludeTools: ["subagent"] });
  await session.prompt("Say hello");
  assert.ok(requests[0].tools.some((tool) => tool.name === "tool_search"));
  assert.doesNotMatch(requests[0].prompt ?? "", /tool_search with query "subagent"/);
});

test("tool_search stays inactive by default, but /subagent still loads delegation", async (t) => {
  const { session, requests } = await startFixture(t);
  await session.prompt("Say hello");
  assert.equal(requests[0].tools.some((tool) => tool.name === "tool_search" || tool.name === "subagent"), false);
  assert.doesNotMatch(requests[0].prompt ?? "", /tool_search with query "subagent"/);
  await session.prompt("/subagent");
  await session.prompt("Delegation is available manually");
  assert.equal(requests[1].tools.some((tool) => tool.name === "tool_search"), false);
  assert.match(requests[1].tools.find((tool) => tool.name === "subagent")?.description ?? "", /\*\*planner\*\*/);
});

test("the tools modifier -tool_search overrides defaultTools without being reactivated", async (t) => {
  const { session, requests } = await startFixture(t, {
    settings: { defaultTools: ["+tool_search"] },
    tools: ["-tool_search"],
  });
  await session.prompt("Say hello");
  assert.equal(requests[0].tools.some((tool) => tool.name === "tool_search"), false);
  assert.doesNotMatch(requests[0].prompt ?? "", /tool_search with query "subagent"/);
});

test("the package does not expose prompt templates", async () => {
  const cwd = process.env.PI_CODING_AGENT_DIR;
  const packageRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const settingsManager = SettingsManager.inMemory({ packages: [packageRoot] });
  const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager, noExtensions: true });
  await loader.reload();
  assert.deepEqual(loader.getPrompts().prompts, []);
});
