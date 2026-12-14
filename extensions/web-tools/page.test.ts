import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { createConnection } from "node:net";
import { Readable } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { beforeEach, test, type TestContext } from "node:test";
import tls from "node:tls";
import { gzipSync } from "node:zlib";
import { fetchPage, htmlText, isPublicIp, pageUrl, selectPublicAddresses } from "./page.ts";

beforeEach((t) => {
  for (const key of ["https_proxy", "HTTPS_PROXY", "no_proxy", "NO_PROXY"]) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
});

test("a fetch rejects on cancellation without waiting for system DNS", async (t) => {
  const { promise, resolve } = Promise.withResolvers<dns.LookupAddress[]>();
  const resolver = t.mock.method(dns, "lookup", () => promise);
  const controller = new AbortController();
  const cancelled = new Error("Cancelled by caller");
  try {
    const pending = fetchPage("https://site.com", { signal: controller.signal });
    controller.abort(cancelled);
    const outcome = await Promise.race([pending.catch((error: unknown) => error), nextTurn("still waiting for DNS")]);
    assert.equal(resolver.mock.callCount(), 1);
    assert.equal(outcome, cancelled);
  } finally {
    resolve([]);
  }
});

test("Fake-IP DNS fallback requires an approved hostname or explicit opt-in", async (t) => {
  const key = "PI_WEB_READER_DOH_ALL_HOSTS";
  const previous = process.env[key];
  delete process.env[key];
  const attemptedDoH = new Error("Stop before HTTPS request");
  t.mock.method(dns, "lookup", async () => [{ address: "198.18.0.91", family: 4 }]);
  const request = t.mock.method(https, "request", (url: URL) => {
    assert.equal(url.hostname, "cloudflare-dns.com");
    throw attemptedDoH;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(fetchPage("https://site.com"), /Blocked/);
    assert.equal(request.mock.callCount(), 0);
    await assert.rejects(fetchPage("https://github.com"), { message: /github\.com: DNS:/, cause: attemptedDoH });
    process.env[key] = "1";
    await assert.rejects(fetchPage("https://site.com"), { message: /site\.com: DNS:/, cause: attemptedDoH });
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    request.mock.restore();
    syncBuiltinESMExports();
  }
});

const publicV4 = { address: "140.82.112.4", family: 4 };
const otherV4 = { address: "140.82.112.5", family: 4 };
const publicV6 = { address: "2606:4700::1111", family: 6 };

function mockPinnedRequests(t: TestContext, run: (request: EventEmitter, signal: AbortSignal, reply: (response: unknown) => void) => void) {
  const attempted: string[] = [];
  const mock = t.mock.method(https, "request", (_url: URL, options: https.RequestOptions, reply: (response: unknown) => void) => {
    const outgoing = new EventEmitter();
    return Object.assign(outgoing, { end() {
      options.lookup!("site.com", {}, (_error, address) => attempted.push(address as string));
      run(outgoing, options.signal!, reply);
    } });
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  return attempted;
}

function stubResponse(statusCode: number, chunks: Iterable<Buffer> | AsyncIterable<Buffer> = [Buffer.from("guide")]) {
  return Object.assign(Readable.from(chunks), { statusCode, headers: { "content-type": "text/plain" } });
}

function connectionError(code: string) {
  return Object.assign(new Error(code), { code });
}

test("a transient target connection error uses at most one other checked address", async (t) => {
  t.mock.method(dns, "lookup", async () => [publicV4, otherV4, publicV6]);
  let calls = 0;
  let failBoth = false;
  const attempted = mockPinnedRequests(t, (outgoing, _signal, reply) => {
    if (++calls === 1 || failBoth) outgoing.emit("error", connectionError("ECONNRESET"));
    else reply(stubResponse(200));
  });
  assert.equal((await fetchPage("https://site.com")).text, "guide");
  assert.deepEqual(attempted, [publicV4.address, publicV6.address]);
  failBoth = true;
  await assert.rejects(fetchPage("https://site.com"), { code: "ECONNRESET", message: /TCP connect/ });
  assert.deepEqual(attempted.slice(2), [publicV4.address, publicV6.address]);
});

test("target headers deadline advances to the alternate, but received headers stop that timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(dns, "lookup", async () => [publicV4, otherV4]);
  const firstStarted = Promise.withResolvers<void>();
  const bodyStarted = Promise.withResolvers<AbortSignal>();
  const finishBody = Promise.withResolvers<void>();
  let calls = 0;
  let holdBody = false;
  const attempted = mockPinnedRequests(t, (outgoing, signal, reply) => {
    const socket = new EventEmitter();
    outgoing.emit("socket", socket);
    socket.emit("connect");
    socket.emit("secureConnect");
    signal.addEventListener("abort", () => outgoing.emit("error", connectionError("ABORT_ERR")), { once: true });
    if (holdBody) {
      reply(stubResponse(200, (async function* () {
        bodyStarted.resolve(signal);
        await finishBody.promise;
        yield Buffer.from("guide");
      })()));
    } else if (++calls === 1) firstStarted.resolve();
    else reply(stubResponse(200));
  });
  const pending = fetchPage("https://site.com");
  await firstStarted.promise;
  t.mock.timers.tick(4_000);
  assert.equal((await pending).text, "guide");
  assert.deepEqual(attempted, [publicV4.address, otherV4.address]);

  holdBody = true;
  const body = fetchPage("https://site.com");
  const activeSignal = await bodyStarted.promise;
  t.mock.timers.tick(4_000);
  assert.equal(activeSignal.aborted, false);
  finishBody.resolve();
  assert.equal((await body).text, "guide");
  assert.deepEqual(attempted.slice(2), [publicV4.address]);
});

test("HTTP errors, certificate failures, interrupted bodies, and caller abort do not use the alternate", async (t) => {
  t.mock.method(dns, "lookup", async () => [publicV4, otherV4]);
  const controller = new AbortController();
  const reason = new Error("Cancelled by caller");
  let calls = 0;
  const attempted = mockPinnedRequests(t, (outgoing, _signal, reply) => {
    if (++calls === 1) reply(stubResponse(404));
    else if (calls === 2) {
      const socket = new EventEmitter();
      outgoing.emit("socket", socket);
      socket.emit("connect");
      outgoing.emit("error", connectionError("ERR_TLS_CERT_ALTNAME_INVALID"));
    } else if (calls === 3) {
      reply(stubResponse(200, (async function* () { throw connectionError("ECONNRESET"); })()));
    } else {
      controller.abort(reason);
      outgoing.emit("error", connectionError("ABORT_ERR"));
    }
  });
  await assert.rejects(fetchPage("https://site.com"), /HTTP 404/);
  await assert.rejects(fetchPage("https://site.com"), { code: "ERR_TLS_CERT_ALTNAME_INVALID", message: /TLS handshake/ });
  await assert.rejects(fetchPage("https://site.com"), { code: "ECONNRESET", message: /response body/ });
  await assert.rejects(fetchPage("https://site.com", { signal: controller.signal }), (error) => error === reason);
  assert.deepEqual(attempted, Array(4).fill(publicV4.address));
});

async function listenLocally(t: TestContext, server: ReturnType<typeof createServer> | https.Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
}

test("configured proxy receives the checked public IP, not the original hostname", async (t) => {
  t.mock.method(dns, "lookup", async () => [publicV4, otherV4]);
  const authorities: (string | undefined)[] = [];
  const proxy = createServer().on("connect", (request, socket) => {
    authorities.push(request.url);
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  const port = await listenLocally(t, proxy);
  await assert.rejects(fetchPage("https://site.com", {
    proxy: `http://127.0.0.1:${port}`,
    signal: AbortSignal.timeout(500),
  }), /proxy CONNECT: Proxy CONNECT returned HTTP 502/);
  assert.deepEqual(authorities, ["140.82.112.4:443"]);
});

test("HTTPS proxy variables are honored, with explicit settings taking precedence", async (t) => {
  t.mock.method(dns, "lookup", async () => [publicV4]);
  const direct = mockPinnedRequests(t, (_outgoing, _signal, reply) => reply(stubResponse(200)));
  const authorities: (string | undefined)[] = [];
  const port = await listenLocally(t, createServer().on("connect", (request, socket) => {
    authorities.push(request.url);
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  }));
  const proxy = `http://127.0.0.1:${port}`;
  const rejected = /proxy CONNECT: Proxy CONNECT returned HTTP 502/;
  const signal = () => AbortSignal.timeout(500);

  process.env.https_proxy = proxy;
  process.env.HTTPS_PROXY = "unsupported://proxy.invalid";
  await assert.rejects(fetchPage("https://site.com", { signal: signal() }), rejected);
  delete process.env.https_proxy;
  process.env.HTTPS_PROXY = proxy;
  await assert.rejects(fetchPage("https://site.com", { signal: signal() }), rejected);
  process.env.https_proxy = "unsupported://proxy.invalid";
  process.env.NO_PROXY = "*";
  assert.equal((await fetchPage("https://site.com", { signal: signal() })).text, "guide");
  await assert.rejects(fetchPage("https://site.com", { proxy, signal: signal() }), rejected);
  assert.deepEqual(authorities, Array(3).fill("140.82.112.4:443"));
  assert.deepEqual(direct, [publicV4.address]);
});

test("NO_PROXY matches domain boundaries and is checked again after a redirect", async (t) => {
  t.mock.method(dns, "lookup", async () => [publicV4]);
  const port = await listenLocally(t, createServer().on("connect", (_request, socket) => {
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  }));
  process.env.https_proxy = `http://127.0.0.1:${port}`;
  process.env.no_proxy = "unused.com, .SITE.COM";
  process.env.NO_PROXY = "*";
  const attempted = mockPinnedRequests(t, (_outgoing, _signal, reply) => {
    reply(Object.assign(stubResponse(302), { headers: { location: "https://notsite.com/guide" } }));
  });
  await assert.rejects(fetchPage("https://docs.site.com/start", { signal: AbortSignal.timeout(500) }),
    /notsite\.com: proxy CONNECT: Proxy CONNECT returned HTTP 502/);
  assert.deepEqual(attempted, [publicV4.address]);
});

test("a proxy tunnel reads HTTPS, checks the redirect IP, and rejects the wrong TLS hostname", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ffill-test-tls-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const certPath = join(dir, "cert.pem");
  const keyPath = join(dir, "key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
    "-nodes", "-days", "1", "-subj", "/CN=site.com", "-addext", "subjectAltName=DNS:site.com,DNS:docs.site.com",
    "-keyout", keyPath, "-out", certPath], { timeout: 10_000 });
  const cert = readFileSync(certPath);
  const key = readFileSync(keyPath);
  t.mock.method(dns, "lookup", async (host: string) => [
    { address: host === "docs.site.com" ? "140.82.112.5" : "140.82.112.4", family: 4 },
  ]);
  const connect = tls.connect;
  const trustFixture = t.mock.method(tls, "connect", (options: tls.ConnectionOptions) =>
    connect({ ...options, ca: cert }));
  syncBuiltinESMExports();
  t.after(() => {
    trustFixture.mock.restore();
    syncBuiltinESMExports();
  });

  const hosts: (string | undefined)[] = [];
  const originPort = await listenLocally(t, https.createServer({ key, cert }, (request, response) => {
    hosts.push(request.headers.host);
    if (request.url === "/start") {
      response.writeHead(302, { location: "https://docs.site.com/guide" }).end();
    } else {
      response.writeHead(200, { "content-type": "text/plain" }).end("A local guide");
    }
  }));
  const authorities: (string | undefined)[] = [];
  const proxyPort = await listenLocally(t, createServer().on("connect", (request, socket) => {
    authorities.push(request.url);
    // Route all CONNECT targets to the local fixture; never contact external IPs.
    const upstream = createConnection(originPort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.pipe(upstream).pipe(socket);
    });
    socket.on("close", () => upstream.destroy());
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
  }));
  const proxy = `http://127.0.0.1:${proxyPort}`;
  assert.deepEqual(await fetchPage("https://site.com/start", { proxy, signal: AbortSignal.timeout(3000) }), {
    url: "https://docs.site.com/guide", text: "A local guide", truncated: false,
  });
  assert.deepEqual(authorities, ["140.82.112.4:443", "140.82.112.5:443"]);
  await assert.rejects(fetchPage("https://wrong.site.com/guide", { proxy, signal: AbortSignal.timeout(3000) }), {
    code: "ERR_TLS_CERT_ALTNAME_INVALID",
  });
  assert.deepEqual(hosts, ["site.com", "docs.site.com"]);
});

test("fetch_content pages and searches cached text without another request", async (t) => {
  const { default: register } = await import("./index.ts");
  type Execute = (id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{
    content: { text: string }[];
    details: {
      responseId: string; url: string; nextOffset?: number | null; cacheTruncated?: boolean;
      matchCount?: number; shownMatches?: number; ranges?: { start: number; end: number; matchOffset: number }[];
    };
  }>;
  let execute: Execute | undefined;
  const events = new Map<string, () => void>();
  register({
    on(event: string, handler: () => void) { events.set(event, handler); },
    getSettings: () => ({}),
    registerTool(tool: { name: string; execute: Execute }) {
      if (tool.name === "fetch_content") execute = tool.execute;
    },
  } as unknown as Parameters<typeof register>[0]);
  assert.ok(execute, "the extension registers fetch_content");

  t.mock.method(dns, "lookup", async () => [{ address: "140.82.112.4", family: 4 }]);
  const request = t.mock.method(https, "request", (url: URL, _options, reply) => {
    const text = url.pathname === "/long"
      ? `${"X [a.b]\n".repeat(9)}🙂${"x".repeat(6_999)}\nBeyond default preview\n${"x".repeat(23_000)}\nUncached tail`
      : url.pathname === "/focused"
        ? `${"P".repeat(2_100)}\n🙂 Setup\n\n    Use the settings page.\n${"-".repeat(800)}${"Setup\nNext example.\n".padEnd(800, "-").repeat(4)}`
        : url.pathname === "/boundary"
          ? `${"B".repeat(1_900)}\n${"C".repeat(1_000)}`
          : "Overview\n\nAuth token: use the settings page.🙂";
    return Object.assign(new EventEmitter(), {
      end: () => reply(Object.assign(Readable.from([Buffer.from(text)]), {
        statusCode: 200, headers: { "content-type": "text/plain" },
      })),
    });
  });
  syncBuiltinESMExports();
  try {
    const first = await execute("fetch", { url: "https://site.com/guide", mode: "readable", maxChars: 8 });
    const { responseId } = first.details;
    assert.ok(responseId);
    assert.doesNotMatch(first.content[0].text, /Auth token/);
    assert.equal(first.details.nextOffset, 8);
    assert.match(first.content[0].text, /Next offset: 8/);
    const next = await execute("next", { responseId, offset: first.details.nextOffset, maxChars: 13 });
    const nextText = next.content[0].text;
    assert.equal(nextText.slice(nextText.indexOf("\n\n") + 2), "\n\nAuth token:");
    assert.equal(next.details.nextOffset, 21);
    const last = await execute("last", { responseId, offset: 44, maxChars: 1 });
    assert.equal(last.content[0].text.split("\n\n")[1], "🙂");
    assert.equal(last.details.nextOffset, null);
    assert.equal(last.details.cacheTruncated, false);
    assert.match(last.content[0].text, /End of cache\./);
    await assert.rejects(execute("out-of-range", { responseId, offset: 46 }), /exceeds the cached length/);
    await assert.rejects(execute("mixed-modes", { responseId, query: "auth", offset: 0 }), /Provide either/);
    await assert.rejects(execute("offset-on-url", { url: "https://site.com/guide", offset: 0 }), /Provide either/);
    await assert.rejects(execute("oversized-page", { responseId, offset: 0, maxChars: 6_001 }), /must not exceed 6000/);
    const followup = await execute("lookup", { responseId, query: " AUTH TOKEN " });
    assert.equal(followup.details.url, "https://site.com/guide");
    assert.match(followup.content[0].text, /Auth token: use the settings page\./);
    assert.equal(followup.details.matchCount, 1);
    assert.equal(followup.details.ranges?.[0].matchOffset, 10);
    assert.match((await execute("miss", { responseId, query: "not on this page" })).content[0].text, /No matches/);
    await assert.rejects(execute("ambiguous", { url: "https://site.com/guide", responseId, query: "token" }), /Provide either/);
    await assert.rejects(execute("empty", { responseId, query: "  " }), /non-empty/);
    events.get("session_shutdown")?.();
    await assert.rejects(execute("expired", { responseId, offset: 0 }), /Fetch the URL again/);
    assert.equal(request.mock.callCount(), 1);

    const long = await execute("long", { url: "https://site.com/long" });
    const longId = long.details.responseId;
    const [, preview] = long.content[0].text.split("\n\n");
    assert.equal(Array.from(preview).length, 2_000);
    const continuation = await execute("continue", { responseId: longId, offset: long.details.nextOffset });
    assert.equal(continuation.content[0].text.split("\n\n")[1].length, 2_000);
    assert.equal(continuation.details.nextOffset, 4_000);
    const cacheEnd = await execute("cache-end", { responseId: longId, offset: 29_998 });
    assert.equal(cacheEnd.content[0].text.split("\n\n")[1], "xx");
    assert.equal(cacheEnd.details.nextOffset, null);
    assert.equal(cacheEnd.details.cacheTruncated, true);
    assert.match(cacheEnd.content[0].text, /End of cache\. Only the beginning of this page was cached\./);
    const beyondPreview = await execute("beyond-preview", { responseId: longId, query: "Beyond default preview" });
    assert.match(beyondPreview.content[0].text, /Beyond default preview/);
    const bounded = await execute("bounded", { responseId: longId, query: "[a.b]" });
    assert.equal(bounded.details.matchCount, 9);
    assert.equal(bounded.details.ranges?.length, 1, "overlapping excerpts are merged");
    assert.match(bounded.content[0].text, /Showing 9 of 9 matches/);
    const tail = await execute("tail", { responseId: longId, query: "Uncached tail" });
    assert.match(tail.content[0].text, /Only the beginning of this page was cached/);
    let newestId = longId;
    for (let i = 0; i < 16; i++) {
      newestId = (await execute(`fill-${i}`, { url: "https://site.com/guide" })).details.responseId;
    }
    await assert.rejects(execute("evicted", { responseId: longId, query: "[a.b]" }), /Fetch the URL again/);
    assert.match((await execute("newest", { responseId: newestId, query: "token" })).content[0].text, /Auth token/);
    assert.equal(request.mock.callCount(), 18);

    const boundary = await execute("boundary", { url: "https://site.com/boundary" });
    assert.equal(boundary.details.nextOffset, 1_901, "default preview prefers a nearby line boundary");
    const boundaryNext = await execute("boundary-next", { responseId: boundary.details.responseId, offset: 1_901, maxChars: 4 });
    assert.equal(boundaryNext.content[0].text.split("\n\n")[1], "CCCC");

    const focused = await execute("focused", { url: "https://site.com/focused", query: "setup" });
    const range = focused.details.ranges?.[0];
    assert.ok(range);
    assert.equal(range.matchOffset, 2_103, "emoji before the match counts as one code point");
    assert.equal(focused.details.matchCount, 5);
    assert.equal(focused.details.shownMatches, 3);
    assert.equal(focused.details.ranges?.length, 3);
    assert.match(focused.content[0].text, /Showing 3 of 5 matches/);
    assert.match(focused.content[0].text, /Setup\n\n    Use the settings page\./);
    assert.doesNotMatch(focused.content[0].text, /P{121}/, "no unsolicited preview");
    assert.ok(Array.from(focused.content[0].text).length < 2_200);
    const exact = await execute("focused-followup", { responseId: focused.details.responseId, offset: range.matchOffset, maxChars: 5 });
    assert.equal(exact.content[0].text.split("\n\n")[1], "Setup");
    await assert.rejects(execute("focused-mixed", { url: "https://site.com/focused", query: "setup", maxChars: 1 }), /maxChars is only for ranges/);
    const focusedMiss = await execute("focused-miss", { url: "https://site.com/long", query: "Uncached tail" });
    assert.match(focusedMiss.content[0].text, /No matches.*Only the beginning of this page was cached/);
    assert.equal(request.mock.callCount(), 21);
  } finally {
    request.mock.restore();
    syncBuiltinESMExports();
  }
});

test("read a gzip page and enforce separate wire and decoded size limits", async (t) => {
  const html = gzipSync("<main>中文 guide</main>");
  const limit = 2 * 1024 * 1024;
  // Stored gzip blocks add framing bytes, so the decoded body still fits.
  const wireBody = gzipSync(Buffer.alloc(limit, "x"), { level: 0 });
  const midpoint = Math.floor(wireBody.length / 2);
  const bodies = new Map([
    ["/guide", [html]],
    ["/decoded-limit", [gzipSync(Buffer.alloc(limit + 1, "x"))]],
    ["/wire-limit", [wireBody.subarray(0, midpoint), wireBody.subarray(midpoint)]],
    ["/invalid", [Buffer.from("not gzip")]],
  ]);
  t.mock.method(dns, "lookup", async () => [{ address: "140.82.112.4", family: 4 }]);
  const request = t.mock.method(https, "request", (url: URL, _options, reply) => {
    const chunks = bodies.get(url.pathname);
    assert.ok(chunks);
    return Object.assign(new EventEmitter(), {
      end: () => reply(Object.assign(Readable.from(chunks), {
        statusCode: 200, headers: { "content-type": "text/html", "content-encoding": "gzip" },
      })),
    });
  });
  syncBuiltinESMExports();
  try {
    const url = "https://site.com/guide";
    assert.deepEqual(await fetchPage(url), { url, text: "中文 guide", truncated: false });
    await assert.rejects(fetchPage("https://site.com/decoded-limit"), /Decoded response exceeds 2097152 bytes/);
    await assert.rejects(fetchPage("https://site.com/wire-limit"), /Response exceeds 2097152 bytes/);
    await assert.rejects(fetchPage("https://site.com/invalid"), { code: "Z_DATA_ERROR" });
  } finally {
    request.mock.restore();
    syncBuiltinESMExports();
  }
});

test("reject an oversized Content-Length without reading the body", async (t) => {
  let bodyStarted = false;
  const response = Object.assign(new Readable({
    read() {
      bodyStarted = true;
      this.push("Unneeded body");
      this.push(null);
    },
  }), { statusCode: 200, headers: { "content-type": "text/plain", "content-length": "2097153" } });
  t.mock.method(dns, "lookup", async () => [{ address: "140.82.112.4", family: 4 }]);
  const request = t.mock.method(https, "request", (_url: URL, _options: unknown, reply: (res: typeof response) => void) =>
    Object.assign(new EventEmitter(), { end: () => reply(response) }));
  syncBuiltinESMExports();
  try {
    await assert.rejects(fetchPage("https://site.com"), /Response exceeds 2097152 bytes/);
    assert.equal(bodyStarted, false);
    assert.equal(response.destroyed, true);
  } finally {
    request.mock.restore();
    syncBuiltinESMExports();
  }
});

test("private, special, mapped, and Fake-IP addresses are never connection targets", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "100.64.2.3", "169.254.169.254", "192.168.0.1", "198.18.0.91", "224.0.0.1", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "64:ff9b::a00:1", "2002:a00:1::1", "2001:db8::1"]) {
    assert.equal(isPublicIp(address), false, address);
  }
  assert.equal(isPublicIp("140.82.112.4"), true);
  assert.equal(isPublicIp("2606:4700::1111"), true);
  assert.throws(() => selectPublicAddresses("site.com", [publicV4, { address: "127.0.0.1", family: 4 }]), /Blocked/);
  assert.throws(() => selectPublicAddresses("site.com", [{ address: "198.18.0.91", family: 4 }]), /Blocked/);
  assert.deepEqual(selectPublicAddresses("site.com", [publicV4, publicV4]), [publicV4]);
  assert.deepEqual(selectPublicAddresses("site.com", [publicV4, otherV4]), [publicV4, otherV4]);
});

test("URL validation applies equally to an initial URL or a redirect", () => {
  const base = pageUrl("https://github.com/repo#readme");
  assert.equal(pageUrl("/other", base).href, "https://github.com/other");
  for (const url of ["http://github.com", "https://github.com:444", "https://user@github.com", "https://2130706433", "https://[::1]", "//router.local", "file:///etc/hosts"]) {
    assert.throws(() => pageUrl(url, base), /Only public HTTPS/);
  }
});

test("extract the article without navigation or embedded scripts", () => {
  assert.equal(htmlText('<head><title>Ignored</title></head><main><nav>menu</nav><article><h1>Hi &amp; welcome</h1><script>ignore()</script><!-- hidden --><p>Read <b>this</b> &#x1f44b;.</p></article></main>'), "Hi & welcome\n\nRead this 👋.");
});

test("preserve main content before and after a nested article", () => {
  const html = "<main><h1>Guide overview</h1><article><p>Featured example</p></article><p>Required setup</p></main>";
  assert.equal(htmlText(html), "Guide overview\n\nFeatured example\n\nRequired setup");
});

test("prefer a standalone article when no main region exists", () => {
  assert.equal(htmlText("<p>Unrelated introduction</p><article><p>Useful content</p></article>"), "Useful content");
});

test("keep main content when the nested article contains only whitespace", () => {
  assert.equal(htmlText("<main><h1>Guide</h1><article><p>&nbsp;</p></article><p>Useful content</p></main>"), "Guide\n\nUseful content");
});

test("omit declarations and explicitly hidden or search UI without discarding visible notes", () => {
  const html = '<!DOCTYPE html><main><aside>Keep this note</aside><div hidden><div>Hidden</div>Still hidden</div><dialog>Subscribe</dialog><form aria-label="Site search" role="search"><button>Search</button></form><p>Useful text</p></main>';
  assert.equal(htmlText(html), "Keep this note\nUseful text");
  assert.equal(htmlText('<!doctype html><p><a title="A > B">Read more</a></p>'), "Read more");
});

test("a hidden paragraph with an omitted end tag does not swallow visible content", () => {
  assert.equal(htmlText("<main><p hidden>Hidden<p>Visible</main>"), "Visible");
  assert.equal(htmlText("<main><p hidden>Hidden<section>Visible</section></main>"), "Visible");
  assert.equal(htmlText("<main><p hidden><template><p>Hidden</p></template>Hidden<p>Visible</main>"), "Visible");
});

test("preserve cell boundaries and preformatted indentation", () => {
  const html = '<article><table><tr><th>Name</th><th>Value</th></tr><tr><td>Timeout</td><td>15s</td></tr></table><pre>if ready:\r\n    run()</pre></article>';
  assert.equal(htmlText(html), "Name | Value\nTimeout | 15s\n\nif ready:\n    run()");
});

test("extract readable table rows without empty separators or block-wrapper breaks", () => {
  const html = `<main><p>Examples</p><table>
    <tr><td><img src="first.webp" alt="Coffee &amp; tea"></td><td><img alt='Night > Day' src="second.webp"></td></tr>
    <tr><td><img src="decoration.webp" alt=""></td><td>&nbsp;</td></tr>
    <tr><td><div>Name</div><p>and details</p></td><td></td><td><div>Value<img alt="decorative icon"></div></td></tr>
    <tr><td>Code</td><td><pre>if ready:\n    run()</pre></td></tr>
  </table><p>Install</p></main>`;
  assert.equal(htmlText(html), "Examples\n\nCoffee & tea | Night > Day\nName and details | | Value\nCode |\nif ready:\n    run()\n\nInstall");
});

test("flatten decoded whitespace in table text and image alternatives without double decoding", () => {
  const html = '<table><tr><td>Coffee&#10;shop &amp;#10;</td><td><img alt="Night&#xA;page"></td></tr></table>';
  assert.equal(htmlText(html), "Coffee shop &#10; | Night page");
});

test("preserve nested columns and distinguish them from outer columns", () => {
  const html = '<table><tr><td><table><tr><td>A</td><td>B</td></tr><tr><td> </td><td></td></tr><tr><td>C</td><td>D</td></tr></table></td><td>E</td></tr></table>';
  assert.equal(htmlText(html), "[A | B; C | D] | E");
});

test("a long unfinished tag does not stall text extraction", () => {
  assert.equal(htmlText(`<article><p>Hello</p><span${" ".repeat(100_000)}</article>`), "Hello\n<span");
});
