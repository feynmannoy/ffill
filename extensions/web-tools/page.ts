import dns from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { Agent, request } from "node:https";
import { BlockList, isIP, type Socket } from "node:net";
import { pipeline } from "node:stream/promises";
import { connect as tlsConnect } from "node:tls";
import { createGunzip } from "node:zlib";

const MAX_BODY = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const FIRST_ADDRESS_HEADERS_MS = 4_000;
const transientConnectionCodes = new Set([
  "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETDOWN", "ENETUNREACH", "EPIPE", "ETIMEDOUT",
]);
export const MAX_PAGE_CHARS = 30_000;
const privateRanges = new BlockList();
for (const [base, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) privateRanges.addSubnet(base, bits, "ipv4");
for (const [base, bits] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) privateRanges.addSubnet(base, bits, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const defaultDohHosts = new Set(["github.com", "raw.githubusercontent.com"]);
const fakeIp = new BlockList();
fakeIp.addSubnet("198.18.0.0", 15, "ipv4");

export function isPublicIp(ip: string): boolean {
  if (ip.includes("%")) return false;
  const family = isIP(ip);
  if (family === 4) return !privateRanges.check(ip, "ipv4");
  return family === 6 && globalV6.check(ip, "ipv6") && !privateRanges.check(ip, "ipv6");
}

export function pageUrl(input: string, base?: URL): URL {
  const url = new URL(input, base);
  const host = url.hostname;
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/i.test(host) ||
      /\.(?:local|localhost|internal|invalid|test|example|onion|home\.arpa)$/i.test(host)) {
    throw new Error("Only public HTTPS hostnames on port 443 are supported.");
  }
  url.hash = "";
  return url;
}

type Address = { address: string; family: number };
type Reply = { status: number; location?: string; type: string; body: string };
type FetchPhase = "DNS" | "proxy CONNECT" | "TCP connect" | "TLS handshake" | "response headers" | "response body";
type Progress = (phase: FetchPhase) => void;

function errorCode(cause: unknown): string | undefined {
  return cause instanceof Error && "code" in cause && typeof cause.code === "string" ? cause.code : undefined;
}

function stageError(host: string, phase: FetchPhase, cause: unknown) {
  const detail = cause instanceof Error && cause.name === "TimeoutError"
    ? `total deadline exceeded (${FETCH_TIMEOUT_MS / 1000} seconds)`
    : cause instanceof Error ? cause.message : "unknown error";
  return Object.assign(new Error(`${host}: ${phase}: ${detail}`, { cause }), { code: errorCode(cause) });
}

function openTunnel(proxy: URL, ip: Address, signal: AbortSignal): Promise<Socket> {
  const authority = ip.family === 6 ? `[${ip.address}]:443` : `${ip.address}:443`;
  const proxyRequest = proxy.protocol === "https:" ? request : httpRequest;
  return new Promise((resolve, reject) => {
    const req = proxyRequest(proxy, {
      agent: false, method: "CONNECT", path: authority, headers: { host: authority }, signal,
    });
    req.once("connect", (res, socket, head) => {
      if (res.statusCode !== 200 || signal.aborted) {
        socket.destroy();
        reject(signal.aborted ? signal.reason : new Error(`Proxy CONNECT returned HTTP ${res.statusCode}.`));
        return;
      }
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.once("error", reject);
    req.end();
  });
}

async function* limitBytes(source: AsyncIterable<Buffer>, maxBytes: number, message: string) {
  let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(message);
    yield chunk;
  }
}

async function readUtf8(source: AsyncIterable<Buffer>, maxBytes: number, message: string) {
  const chunks: Buffer[] = [];
  for await (const chunk of limitBytes(source, maxBytes, message)) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

// Both routes connect to the checked IP, with TLS verification for the original host.
async function get(url: URL, ip: Address, signal: AbortSignal, {
  proxy, maxBytes = MAX_BODY, accept = "text/html, text/plain, text/markdown, application/json", progress,
}: { proxy?: URL; maxBytes?: number; accept?: string; progress?: Progress } = {}): Promise<Reply> {
  signal.throwIfAborted();
  if (proxy) progress?.("proxy CONNECT");
  const tunnel = proxy ? await openTunnel(proxy, ip, signal) : undefined;
  let agent: Agent | false = false;
  if (tunnel) {
    if (signal.aborted) {
      tunnel.destroy();
      signal.throwIfAborted();
    }
    agent = new Agent();
    agent.createConnection = () => tlsConnect({ socket: tunnel, servername: url.hostname, rejectUnauthorized: true });
  }
  progress?.(tunnel ? "TLS handshake" : "TCP connect");
  return new Promise<Reply>((resolve, reject) => {
    const req = request(url, {
      agent,
      family: ip.family,
      autoSelectFamily: false,
      rejectUnauthorized: true,
      lookup: (_hostname, _options, callback) => callback(null, ip.address, ip.family),
      headers: { accept, "accept-encoding": "identity" },
      signal,
    }, async (res) => {
      progress?.("response body");
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      const type = (res.headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();
      try {
        if (status < 200 || status >= 300) {
          res.destroy();
          resolve({ status, location, type, body: "" });
          return;
        }
        if (!/^(?:text\/(?:html|plain|markdown)|application\/(?:json|dns-json|xhtml\+xml))$/.test(type)) {
          throw new Error(`Unsupported content type: ${type || "missing"}`);
        }
        const encoding = res.headers["content-encoding"]?.trim().toLowerCase() || "identity";
        if (encoding !== "identity" && encoding !== "gzip") {
          throw new Error(`Unsupported content encoding from ${url.hostname}: ${encoding}`);
        }
        const sizeError = `Response exceeds ${maxBytes} bytes.`;
        if (Number(res.headers["content-length"]) > maxBytes) throw new Error(sizeError);
        const body = encoding === "gzip"
          ? await pipeline(
            res,
            (source) => limitBytes(source, maxBytes, sizeError),
            createGunzip(),
            (source) => readUtf8(source, maxBytes, `Decoded response exceeds ${maxBytes} bytes.`),
            { signal },
          )
          : await readUtf8(res, maxBytes, sizeError);
        resolve({ status, type, body });
      } catch (error) {
        res.destroy();
        reject(error);
      }
    });
    req.on("socket", (socket) => {
      socket.once("connect", () => progress?.("TLS handshake"));
      socket.once("secureConnect", () => progress?.("response headers"));
    });
    req.on("error", reject);
    req.end();
  }).finally(() => {
    if (agent) agent.destroy();
    tunnel?.destroy();
  });
}

async function cloudflareA(hostname: string, signal: AbortSignal, proxy?: URL): Promise<Address[]> {
  const url = new URL("https://cloudflare-dns.com/dns-query?type=A");
  url.searchParams.set("name", hostname);
  const reply = await get(url, { address: "1.1.1.1", family: 4 }, signal, { proxy, maxBytes: 32 * 1024, accept: "application/dns-json" });
  if (reply.status !== 200) throw new Error(`Public DNS returned HTTP ${reply.status}.`);
  const data = JSON.parse(reply.body) as { Status?: number; Answer?: { type: number; data: string }[] };
  if (data.Status !== 0 || !Array.isArray(data.Answer)) throw new Error(`No public DNS answer for ${hostname}.`);
  return data.Answer.filter((record) => record.type === 1).map((record) => ({ address: record.data, family: 4 }));
}

export function selectPublicAddresses(host: string, addresses: Address[]): [Address, Address?] {
  if (!addresses.length || addresses.some(({ address, family }) => isIP(address) !== family || !isPublicIp(address))) {
    throw new Error(`Blocked non-public or missing DNS address for ${host}.`);
  }
  const first = addresses.find(({ family }) => family === 4) ?? addresses[0];
  // Prefer a different family, then a distinct address in the same family.
  const alternate = addresses.find(({ family }) => family !== first.family) ?? addresses.find(({ address }) => address !== first.address);
  return alternate ? [first, alternate] : [first];
}

async function lookupWithAbort(host: string, signal: AbortSignal): Promise<Address[]> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    // Node's system lookup cannot be cancelled; only stop waiting for its result.
    return await Promise.race([dns.lookup(host, { all: true }), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function resolvePublic(host: string, signal: AbortSignal, proxy?: URL): Promise<[Address, Address?]> {
  try {
    let addresses = await lookupWithAbort(host, signal);
    signal.throwIfAborted();
    const allowDoh = defaultDohHosts.has(host) || process.env.PI_WEB_READER_DOH_ALL_HOSTS === "1";
    if (allowDoh && addresses.length && addresses.every(({ address, family }) => family === 4 && fakeIp.check(address, "ipv4"))) {
      addresses = await cloudflareA(host, signal, proxy);
    }
    return selectPublicAddresses(host, addresses);
  } catch (error) {
    throw stageError(host, "DNS", signal.aborted ? signal.reason : error);
  }
}

async function getPageResponse(url: URL, signal: AbortSignal, proxy?: URL): Promise<Reply> {
  const [first, alternate] = await resolvePublic(url.hostname, signal, proxy);
  let ip = first;
  for (;;) {
    const attempt = alternate && ip === first ? new AbortController() : undefined;
    const requestSignal = attempt ? AbortSignal.any([signal, attempt.signal]) : signal;
    const state: { phase: FetchPhase; timer?: ReturnType<typeof setTimeout> } = { phase: "TCP connect" };
    const progress: Progress = (phase) => {
      if (state.phase === "response body") return;
      state.phase = phase;
      if (phase === "response body") clearTimeout(state.timer);
      else if (attempt && state.timer === undefined && (phase === "TCP connect" || phase === "TLS handshake")) {
        state.timer = setTimeout(() => attempt.abort(new Error(`first address timed out after ${FIRST_ADDRESS_HEADERS_MS / 1000} seconds`)), FIRST_ADDRESS_HEADERS_MS);
      }
    };
    try {
      return await get(url, ip, requestSignal, { proxy, progress });
    } catch (error) {
      const beforeHeaders = state.phase !== "response body" && state.phase !== "proxy CONNECT";
      const retryable = attempt && !signal.aborted && beforeHeaders &&
        (attempt.signal.aborted || transientConnectionCodes.has(errorCode(error) ?? ""));
      if (!alternate || !retryable) throw stageError(url.hostname, state.phase, requestSignal.aborted ? requestSignal.reason : error);
      ip = alternate;
    } finally {
      clearTimeout(state.timer);
    }
  }
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const skippedTags = new Set(["svg", "template", "noscript", "head", "nav", "footer", "search"]);
const rawTags = /^(script|style|iframe)$/;
const voidTags = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
// These opening tags end a paragraph even when the source omits </p>.
const endsParagraph = /^(address|article|aside|blockquote|details|dialog|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|main|menu|nav|ol|p|pre|search|section|table|ul)$/;

// Stop at the next unquoted delimiter so a malformed tag is never scanned again.
function tagBoundary(html: string, start: number): number {
  let quote = "";
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "<" || char === ">") {
      return i;
    }
  }
  return html.length;
}

const attributePattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/g;

function skipElement(name: string, attributes: string): boolean {
  if (skippedTags.has(name)) return true;
  if (!attributes) return name === "dialog";
  let open = false;
  for (const attr of attributes.matchAll(attributePattern)) {
    const key = attr[1].toLowerCase();
    if (key === "hidden") return true;
    if (key === "open") open = true;
    if (key === "role" && (attr[2] ?? attr[3] ?? attr[4])?.trim().toLowerCase() === "search") return true;
  }
  return name === "dialog" && !open;
}

function decodeEntities(text: string, whitespaceOnly = false): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    let decoded = whole;
    if (!entity.startsWith("#")) {
      if (Object.hasOwn(entities, entity)) decoded = entities[entity];
    } else {
      const code = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) decoded = String.fromCodePoint(code);
    }
    return whitespaceOnly && !/^\s$/.test(decoded) ? whole : decoded;
  });
}

const MAX_NESTED_TABLES = 16;
type TextRun = { pre: boolean; chunks: string[] };

function renderText(runs: TextRun[]): string {
  const text = runs.map(({ pre, chunks }, i) => {
    let content = decodeEntities(chunks.join("")).replace(/\r\n?/g, "\n");
    if (pre) return content;
    content = content.replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n");
    if (i === 0) content = content.trimStart();
    if (i === runs.length - 1) content = content.trimEnd();
    return content;
  }).join("");
  return text.trim() ? text : "";
}

export function htmlText(html: string): string {
  const regions = { article: [] as TextRun[], main: [] as TextRun[], page: [] as TextRun[] };
  const tagName = /<(\/?)([a-z][\w:-]*)(?=[\s/>])/iy;
  let article = 0;
  let main = 0;
  let pre = false;
  type SkippedElement = { name: string; depth: number; parent?: SkippedElement };
  let skip: SkippedElement | undefined;
  type Cell = { runs: TextRun[]; alternatives: string[] };
  let row: Cell[] = [];
  let cell: Cell | undefined;
  let inTable = false;
  type NestedTable = { outerRow: Cell[]; outerCell: Cell; hasRows: boolean };
  const nestedTables: NestedTable[] = [];
  let flattenedTables = 0;
  let cursor = 0;
  const append = (text: string, verbatim = pre) => {
    if (!text || skip) return;
    const runs = cell?.runs ?? (main ? regions.main : article ? regions.article : regions.page);
    const last = runs.at(-1);
    if (last?.pre === verbatim) last.chunks.push(text);
    else runs.push({ pre: verbatim, chunks: [text] });
  };
  const flushRow = () => {
    cell = undefined;
    const contents = row.map(({ runs, alternatives }) => {
      if (renderText(runs)) return runs;
      return alternatives.length ? [{ pre: false, chunks: [alternatives.join(" ")] }] : [];
    });
    row = [];
    if (!contents.some((runs) => runs.length)) return;
    const nested = nestedTables.at(-1);
    if (nested) {
      cell = nested.outerCell;
      append(nested.hasRows ? "; " : " [", false);
      nested.hasRows = true;
    } else append("\n", false);
    for (const [index, runs] of contents.entries()) {
      if (index > 0) append(" | ", false);
      for (const [i, run] of runs.entries()) {
        const text = run.chunks.join("");
        if (run.pre) {
          append("\n", false);
          append(text, true);
          if (!text.endsWith("\n")) append("\n", false);
        } else {
          // Decode only whitespace here; final rendering decodes the remaining entities once.
          const flat = decodeEntities(text, true).replace(/\s+/g, " ");
          append(i === 0 || i === runs.length - 1 ? flat.trim() : flat, false);
        }
      }
    }
    cell = undefined;
  };
  const closeTable = () => {
    flushRow();
    const nested = nestedTables.pop();
    if (!nested) {
      inTable = false;
      append("\n");
      return;
    }
    row = nested.outerRow;
    cell = nested.outerCell;
    if (nested.hasRows) append("] ", false);
  };
  while (cursor < html.length) {
    const start = html.indexOf("<", cursor);
    if (start < 0) {
      if (!skip) append(html.slice(cursor));
      break;
    }
    if (!skip) {
      const text = html.slice(cursor, start);
      if (!inTable || cell || text.trim()) append(text);
    }
    if (html.startsWith("<!--", start)) {
      const end = html.indexOf("-->", start + 4);
      cursor = end < 0 ? html.length : end + 3;
      continue;
    }
    const declaration = html.slice(start, start + 9).toLowerCase() === "<!doctype";
    tagName.lastIndex = start;
    const tag = tagName.exec(html);
    if (!tag && !declaration) {
      append("<");
      cursor = start + 1;
      continue;
    }
    const attrsStart = tag ? tagName.lastIndex : start + 9;
    const end = tagBoundary(html, attrsStart);
    if (html[end] !== ">") {
      if (!skip && tag) append(html.slice(start, end));
      cursor = end;
      continue;
    }
    cursor = end + 1;
    if (!tag) continue;
    const name = tag[2].toLowerCase();
    const closing = Boolean(tag[1]);
    if (!closing && rawTags.test(name)) {
      const endTag = new RegExp(`</${name}\\s*>`, "gi");
      endTag.lastIndex = cursor;
      cursor = endTag.exec(html) ? endTag.lastIndex : html.length;
      continue;
    }
    const selfClosing = voidTags.test(name) || (name === "svg" && html[end - 1] === "/");
    if (skip?.name === "p" && !closing && endsParagraph.test(name)) skip = undefined;
    if (skip) {
      if (name === skip.name && !selfClosing) {
        skip.depth += closing ? -1 : 1;
        if (skip.depth === 0) skip = skip.parent;
      } else if (skip.name === "p" && !closing && name === "template") {
        // A paragraph inside template contents cannot close the outer paragraph.
        skip = { name, depth: 1, parent: skip };
      }
      continue;
    }
    if (!closing && skipElement(name, html.slice(attrsStart, end))) {
      if (!selfClosing) skip = { name, depth: 1 };
      continue;
    }
    if (name === "article") article = Math.max(0, article + (closing ? -1 : 1));
    else if (name === "main") main = Math.max(0, main + (closing ? -1 : 1));
    else if (name === "pre") {
      if (closing) pre = false;
      append("\n");
      if (!closing) pre = true;
    } else if (name === "table" && (flattenedTables || (!closing && cell && nestedTables.length >= MAX_NESTED_TABLES))) {
      // Bound repeated row assembly for deeply nested markup while retaining its text.
      flattenedTables += closing ? -1 : 1;
      append(" ");
    } else if (flattenedTables && /^(tr|th|td)$/.test(name)) {
      append(" ");
    } else if (name === "table") {
      if (closing) closeTable();
      else if (cell) {
        nestedTables.push({ outerRow: row, outerCell: cell, hasRows: false });
        row = [];
        cell = undefined;
      } else {
        inTable = true;
        append("\n");
      }
    } else if (name === "tr") {
      flushRow();
    } else if (name === "th" || name === "td") {
      if (closing) cell = undefined;
      else {
        cell = { runs: [], alternatives: [] };
        row.push(cell);
      }
    } else if (name === "img" && !closing && cell) {
      for (const attr of html.slice(attrsStart, end).matchAll(attributePattern)) {
        if (attr[1].toLowerCase() !== "alt") continue;
        const alt = attr[2] ?? attr[3] ?? attr[4] ?? "";
        if (decodeEntities(alt).trim()) cell.alternatives.push(alt);
        break;
      }
    } else if (name === "li" && !closing) append("\n- ");
    else if (/^(h[1-6]|p|br|div|section|ul|ol|blockquote)$/.test(name)) append("\n");
  }
  while (nestedTables.length) closeTable();
  flushRow();
  return renderText(regions.main) || renderText(regions.article) || renderText(regions.page);
}

function parseProxy(value: string, source: string): URL {
  const proxy = URL.parse(value);
  if (!proxy || !["http:", "https:"].includes(proxy.protocol) || proxy.username || proxy.password || proxy.pathname !== "/" || proxy.search || proxy.hash) {
    throw new Error(`${source} must be an HTTP(S) proxy URL without credentials or a path.`);
  }
  return proxy;
}

export async function fetchPage(input: string, options: { maxChars?: number; signal?: AbortSignal; proxy?: string } = {}) {
  const explicitProxy = options.proxy ? parseProxy(options.proxy, "Pi httpProxy") : undefined;
  const envProxy = explicitProxy ? undefined : process.env.https_proxy || process.env.HTTPS_PROXY;
  const noProxy = envProxy ? (process.env.no_proxy || process.env.NO_PROXY || "").toLowerCase().split(",")
    .map((entry) => entry.trim().replace(/^\./, "")).filter(Boolean) : [];
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const maxChars = options.maxChars ?? 12_000;
  if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > MAX_PAGE_CHARS) throw new Error("Invalid output limit.");
  let url = pageUrl(input);
  for (let hop = 0; hop <= 4; hop++) {
    const bypass = noProxy.some((host) => host === "*" || url.hostname === host || url.hostname.endsWith(`.${host}`));
    const proxy = explicitProxy ?? (envProxy && !bypass ? parseProxy(envProxy, "https_proxy/HTTPS_PROXY") : undefined);
    const response = await getPageResponse(url, signal, proxy).catch((error: unknown) => {
      options.signal?.throwIfAborted();
      throw error;
    });
    if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
      url = pageUrl(response.location, url);
      continue;
    }
    if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status} from ${url.hostname}.`);
    const text = (response.type === "text/html" || response.type === "application/xhtml+xml"
      ? htmlText(response.body) : response.body.trim()).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
    if (!text) throw new Error("No readable text; this page may require JavaScript.");
    let end = 0;
    let count = 0;
    for (const character of text) {
      if (count === maxChars) break;
      end += character.length;
      count++;
    }
    return { url: url.href, text: text.slice(0, end), truncated: end < text.length };
  }
  throw new Error("Too many redirects.");
}
