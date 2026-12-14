# Web Tools

This Pi extension pairs public web discovery with direct page reading. Run `/reload` or start a new Pi session after installing it in `~/.pi/agent/extensions/web-tools/`.

## Discover sources: `web_search`

`web_search({ "query": "Node.js AbortSignal timeout documentation" })` returns titles, HTTPS URLs, and snippets of up to 240 characters. It defaults to 5 results (maximum 10) in Keenable's order. For comparisons or broader coverage, ask for 8–10 candidates in one search. Search never fetches result URLs: shortlist the 1–2 original sources most likely to answer the question before calling `fetch_content`. Stop when the evidence is sufficient; read more when it is missing, conflicting, or needs independent corroboration. The 1–2 sources are a starting point, not a hard cap.

Search uses Keenable Pro. To use your account quota, add a `"keenable": { "type": "api_key", "key": "your_key" }` entry to Pi's `auth.json` (normally `~/.pi/agent/auth.json`). On each search, the extension reads that entry unless the `KEENABLE_API_KEY` environment variable is set. It does not read `.env` or write credentials. `auth.json` is gitignored but plaintext; keep it private. Without a key, search uses Keenable's free public endpoint and its per-IP limits. HTTP 402 (quota or balance exhausted) and 429 (rate limited) are reported directly; no other provider receives the query.

Use only public search terms: never send secrets or private project data. No model call, cookies, or result-link fetch is involved. Responses are limited to 256 KiB each, with a shared 12-second deadline per search.

## Read a source: `fetch_content`

`fetch_content({ "url": "https://github.com/mattpocock/skills" })` previews one public HTTPS page (default: 2,000 characters, or a nearby line break). If you already know a word or heading, use `fetch_content({ "url": "https://github.com/mattpocock/skills", "query": "installation" })` to fetch and return only matching excerpts in one call. HTML extraction prefers the complete `main` region (including nested articles), then falls back to a standalone `article` or the page. No search, cookies, login, JavaScript, file writes, or Git clones.

Pi's explicit `httpProxy` takes precedence. Otherwise the reader uses `https_proxy` or `HTTPS_PROXY` (lowercase first), with `no_proxy` or `NO_PROXY` (lowercase first) as a comma-separated list of domains to bypass, including their subdomains. `*` bypasses the environment proxy entirely. The bypass list is checked for each redirect; without a proxy the request goes direct. Proxy URLs must be HTTP(S) without credentials or a path. Every route still connects to a locally checked public IP and verifies TLS for the original hostname.

A fetch returns a `responseId`. To follow up without another network request, choose one:

- **Find a specific fact:** `fetch_content({ responseId, query: "setup" })` returns up to three short excerpts around literal, case-insensitive matches (query limit: 200 characters). Overlapping windows can merge, and excerpts keep their original whitespace. Each excerpt gives its range, first match offset, and where to continue. The result reports how many cached matches it shows. A miss in a truncated cache says nothing about the rest of the page.
- **Read a contiguous passage:** `fetch_content({ responseId, offset: 2000, maxChars: 1200 })`. Use the returned match or continuation offset instead of calculating it. `offset` counts Unicode code points from zero in the extracted text. The default is up to 2,000 characters; an explicit `maxChars` takes an exact slice when enough text remains. The maximum for continuations is 6,000. `offset: 0` reads from the beginning of the cache. Do not combine `query` with `offset` or `maxChars`.

The preview and continuations report the returned range, whether another cached range exists (`details.nextOffset`, `null` at the end), and whether the source exceeded the cache (`details.cacheTruncated`). End of cache does not necessarily mean end of source. Prefer a targeted query when you know what to look for; only continue reading when the existing evidence is insufficient. Keep the relevant facts and source URL, not entire repeated excerpts.

A fetch caches up to 30,000 characters even if `maxChars` asks for a shorter initial output. The cache holds the last 16 successful fetches in memory; IDs expire on eviction, session close or switch, or extension reload. If an ID has expired, fetch the URL again.

The two original URL forms (`{ url }` and `{ url, mode: "readable" }`) remain compatible with `pi-web-access`. The reader uses its own `responseId` follow-up interface, not the upstream follow-up tools. It does not support `urls`, `mode: "raw"`, or `forceClone`.

The tool uses system DNS first. If all answers are Fake-IP addresses (`198.18.0.0/15`), it retries with Cloudflare DNS over HTTPS (IPv4 `A` records only) for `github.com` and `raw.githubusercontent.com` by default. To allow this fallback for other eligible hosts, start Pi with `PI_WEB_READER_DOH_ALL_HOSTS=1`. The resolver receives only the hostname, not the page path or query. The tool never connects to a Fake-IP: it rejects non-public addresses, pins its connection to the checked public IP, verifies TLS, and rechecks every redirect. It does not support per-request DNS/security overrides.

A fetch has a single 15-second network deadline, including DNS, redirects and body reads. At each hop with a second checked public address, the first address gets up to four seconds from starting the target connection to receiving headers. A transient target connection error or expiration of that shorter budget can trigger one attempt at the alternate address, preferring a different IP family. There is no retry after response headers, on certificate validation errors, on proxy failures, or after cancellation. Network errors identify the stage that failed.

The reader handles UTF-8 HTML, text, Markdown, and JSON, with a bounded output. It accepts identity and gzip responses, with a 2 MiB limit on both the received body and the decoded body. HTML extraction skips explicitly hidden elements, closed dialogs, and marked site-search regions; it keeps table-cell separators and preformatted indentation. It does not render JavaScript or CSS, and it does not preserve full HTML link or layout structure.

## Tests

From the repository root, run `npm test`. The proxy test uses loopback servers and generates a temporary key and certificate with OpenSSL; it does not use real credentials.
