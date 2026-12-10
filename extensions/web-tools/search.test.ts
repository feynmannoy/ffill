import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import webTools from "./index.ts";

type Params = { query: string; limit?: number };
type SearchTool = {
  name: string;
  execute: (_id: string, params: Params, signal?: AbortSignal) => Promise<{
    content: { text: string }[];
    structuredContent: { results: { title: string; url: string; snippet: string }[] };
  }>;
};

function searchTool() {
  const tools: SearchTool[] = [];
  webTools({ on() {}, registerTool: (tool: SearchTool) => tools.push(tool) } as unknown as ExtensionAPI);
  const tool = tools.find(({ name }) => name === "web_search");
  assert.ok(tool, "the extension registers web_search");
  assert.ok(tools.some(({ name }) => name === "fetch_content"), "the reader is still registered");
  return tool;
}

function searchResponse(results: unknown[] = []) {
  return Response.json({ results });
}

test.beforeEach(async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-keenable-key-"));
  const savedDir = process.env.PI_CODING_AGENT_DIR;
  const savedKey = process.env.KEENABLE_API_KEY;
  process.env.PI_CODING_AGENT_DIR = dir;
  delete process.env.KEENABLE_API_KEY;
  t.after(async () => {
    if (savedDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedDir;
    if (savedKey === undefined) delete process.env.KEENABLE_API_KEY;
    else process.env.KEENABLE_API_KEY = savedKey;
    await rm(dir, { recursive: true, force: true });
  });
});

test("web_search uses Keenable and returns compact results", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).origin, "https://api.keenable.ai");
    assert.equal(new URL(url).pathname, "/v1/search/public");
    assert.equal(new Headers(init.headers).get("X-Keenable-Title"), "Pi Web Tools");
    assert.deepEqual(JSON.parse(String(init.body)), {
      query: "public terms", max_results: 5, mode: "pro", disable_cards: true, snippet_max_length: 240,
    });
    return searchResponse(Array.from({ length: 6 }, (_, i) => ({ url: `https://example.org/${i}`, snippet: "x".repeat(500) })));
  });
  const result = await searchTool().execute("primary", { query: " public terms " });
  assert.equal(request.mock.callCount(), 1);
  assert.match(result.content[0].text, /^Source: Keenable/);
  assert.deepEqual(result.structuredContent.results.map(({ url, snippet }) => [url, snippet.length]),
    Array.from({ length: 5 }, (_, i) => [`https://example.org/${i}`, 240]));
});

test("web_search uses auth.json unless overridden and ignores .env", async (t) => {
  const dir = process.env.PI_CODING_AGENT_DIR!;
  const envPath = join(dir, ".env");
  const envText = "KEENABLE_API_KEY=keen_dotenv_fixture\n";
  await writeFile(envPath, envText, { mode: 0o600 });
  const authPath = join(dir, "auth.json");
  const authText = JSON.stringify({ keenable: { type: "api_key", key: "keen_auth_fixture" } });
  const keys: (string | null)[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const key = new Headers(init.headers).get("X-API-Key");
    assert.equal(url, key ? "https://api.keenable.ai/v1/search" : "https://api.keenable.ai/v1/search/public");
    keys.push(key);
    return searchResponse();
  });
  const tool = searchTool();
  await tool.execute("dotenv", { query: "public terms" });
  await writeFile(authPath, authText, { mode: 0o600 });
  await tool.execute("auth", { query: "public terms" });
  process.env.KEENABLE_API_KEY = "keen_env_fixture";
  await tool.execute("env", { query: "public terms" });
  assert.deepEqual(keys, [null, "keen_auth_fixture", "keen_env_fixture"]);
  assert.equal(await readFile(authPath, "utf8"), authText);
  assert.equal(await readFile(envPath, "utf8"), envText);
});

test("web_search reports HTTP failures without a second request", async (t) => {
  const tool = searchTool();
  let status = 402;
  const request = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(new URL(url).origin, "https://api.keenable.ai");
    return new Response(null, { status });
  });
  for (const [i, code] of [402, 429, 401, 500].entries()) {
    status = code;
    await assert.rejects(tool.execute("failure", { query: "public terms" }), new RegExp(`Keenable.*HTTP ${status}`));
    assert.equal(request.mock.callCount(), i + 1);
  }
});

test("web_search sends a trimmed public query and returns bounded, deduplicated sources", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).origin, "https://api.keenable.ai");
    assert.equal(init.redirect, "error");
    const request = JSON.parse(String(init.body));
    assert.equal(request.query, "Node.js 中文文档");
    assert.equal(request.max_results, 2);
    return searchResponse([
      { url: "https://nodejs.org/doc#a", title: "Node.js\nDocs", snippet: "API\n reference" },
      { url: "https://nodejs.org/doc#b", title: "Duplicate" },
      { url: "https://user:password@example.com/", title: "Credentials" },
      { url: "javascript:alert(1)", title: "Invalid" },
      { url: "https://example.org/", title: "Example", snippet: "Intro" },
      { url: "https://example.net/", title: "Over limit" },
    ]);
  });
  const result = await searchTool().execute("test", { query: " Node.js 中文文档 ", limit: 2 });
  assert.deepEqual(result.structuredContent.results, [
    { url: "https://nodejs.org/doc#a", title: "Node.js Docs", snippet: "API reference" },
    { url: "https://example.org/", title: "Example", snippet: "Intro" },
  ]);
  assert.match(result.content[0].text, /Node\.js Docs\nhttps:\/\/nodejs\.org\/doc#a\nAPI reference/);
});

test("web_search distinguishes a genuine empty response from an invalid payload", async (t) => {
  const tool = searchTool();
  const request = t.mock.method(globalThis, "fetch", async () => searchResponse());
  assert.deepEqual((await tool.execute("empty", { query: "public terms" })).structuredContent.results, []);
  request.mock.mockImplementationOnce(async () => Response.json({}));
  await assert.rejects(tool.execute("bad-payload", { query: "public terms" }), /invalid results payload/);
});

test("web_search rejects malformed result rows but still filters non-HTTPS links", async (t) => {
  const tool = searchTool();
  const request = t.mock.method(globalThis, "fetch", async () => searchResponse([null, {}]));
  await assert.rejects(tool.execute("malformed", { query: "public terms" }), /invalid result row/);
  request.mock.mockImplementationOnce(async () => searchResponse([{ url: "http://example.org/" }]));
  assert.deepEqual((await tool.execute("filtered", { query: "public terms" })).structuredContent.results, []);
});

test("web_search rejects blank queries without contacting Keenable", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => searchResponse());
  await assert.rejects(searchTool().execute("blank", { query: " \t " }), /non-empty search query/);
  assert.equal(request.mock.callCount(), 0);
});

test("web_search aborts an in-flight request", async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    controller.abort();
    init.signal?.throwIfAborted();
    return searchResponse();
  });
  await assert.rejects(searchTool().execute("cancelled", { query: "public terms" }, controller.signal), { name: "AbortError" });
});

test("web_search caps the decoded response size", async (t) => {
  t.mock.method(globalThis, "fetch", async () => searchResponse([{ url: "https://example.org/", snippet: "x".repeat(256 * 1024) }]));
  await assert.rejects(searchTool().execute("too-large", { query: "public terms" }), /exceeded 256 KiB/);
});

test("web_search rejects non-JSON responses and malformed JSON", async (t) => {
  const tool = searchTool();
  const request = t.mock.method(globalThis, "fetch", async () => new Response("{}"));
  await assert.rejects(tool.execute("wrong-type", { query: "public terms" }), /unexpected content type/);
  request.mock.mockImplementationOnce(async () => new Response("{", { headers: { "content-type": "application/json" } }));
  await assert.rejects(tool.execute("bad-json", { query: "public terms" }), /invalid JSON/);
});
