/**
 * Guard 规则层：只依赖 Node 内置模块；仅现代 Pi 的 edit 路径匹配会检查目录项。
 *
 * 三档判定：
 *   block   = 不可逆且几乎不可能是故意的
 *   confirm = 可能故意，但值得看一眼
 *   ok      = 正常开发
 *
 * 注意：任何字符串判断都能被构造绕过。这一层防的是模型手滑，不是防对手。
 * 运行不可信任务时，应另外使用隔离环境，限制文件、凭据和网络访问。
 */

import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type Level = "block" | "confirm" | "ok";
/** segment = 命中的那一段命令，弹窗只显示它（整条命令动辄十行，倒出来没法读）*/
export type Verdict = { level: Level; reason: string; segment?: string };

/** 允许自由递归删除的临时目录 */
export const TMP_ROOTS = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];

/** child 是否等于 parent 或位于其下 */
export function inside(child: string, parent: string): boolean {
	return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/** 把一行命令拆成独立命令段（粗略处理换行 / ; / && / || / |） */
export function segments(command: string): string[] {
	return command
		.split(/\n|;|&&|\|\||\|/)
		.map((s) => s.trim())
		.filter(Boolean);
}

function tokens(segment: string): string[] {
	return segment.split(/\s+/).filter(Boolean);
}

/** 展开 ~ / ~/x（resolve 不会展开波浪号） */
function expand(t: string): string {
	if (t === "~") return homedir();
	if (t === "~/*") return join(homedir(), "*");
	if (t.startsWith("~/")) return join(homedir(), t.slice(2));
	return t;
}

/** 只分析递归删除：看目标落在哪，而不是一律拦 */
export function analyzeRm(tok: string[], cwd: string): Verdict | null {
	if (tok[0] !== "rm") return null;
	const args = tok.slice(1);
	const flags = args.filter((a) => a.startsWith("-"));
	const targets = args.filter((a) => !a.startsWith("-"));
	const recursive = flags.some((f) => /^-[a-zA-Z]*r/i.test(f) || f === "--recursive");
	if (!recursive || targets.length === 0) return null;

	const home = homedir();
	let confirmation: Verdict | null = null;
	for (const t of targets) {
		if (t === "/*" || t === "~/*") return { level: "block", reason: `递归删除根目录：${t}` };
		if (t.includes("*")) {
			confirmation ??= { level: "confirm", reason: "递归删除通配符目标" };
			continue;
		}
		const p = resolve(cwd, expand(t));
		if (p === "/" || p === home) return { level: "block", reason: `递归删除根目录或家目录：${p}` };
		if (inside(cwd, p)) return { level: "block", reason: `递归删除当前工作目录或其祖先：${p}` };
		if (TMP_ROOTS.some((r) => inside(p, r))) continue;
		if (inside(p, cwd)) continue;
		confirmation ??= { level: "confirm", reason: `递归删除工作目录之外的路径：${p}` };
	}
	return confirmation;
}

const RANK: Record<Level, number> = { ok: 0, confirm: 1, block: 2 };

/** 段首的 shell 关键字：`do rm -rf x` 的真正命令是 rm，不是 do */
const LEADING_KEYWORDS = new Set(["do", "then", "else", "if", "while", "until", "{", "(", "!"]);

/** 去掉段首关键字，后续规则按真正的命令名判定 */
function stripKeywords(tok: string[]): string[] {
	let i = 0;
	while (i < tok.length - 1 && LEADING_KEYWORDS.has(tok[i])) i++;
	return tok.slice(i);
}

/** 单段命令判定。段内规则按"灾难级在前"排列，所以首个命中最严重 */
function classifySegment(seg: string, cwd: string): Verdict {
	const tok = stripKeywords(tokens(seg));
	if (tok.length === 0) return { level: "ok", reason: "" };
	const head = tok[0];

	// 灾难级
	if (/(^|\s)dd\s+if=|(^|\s)mkfs|(^|\s)(shutdown|reboot|halt)(\s|$)/.test(seg))
		return { level: "block", reason: "磁盘/系统级不可逆命令" };
	if (/>\s*\/dev\/(sd|disk|rdisk)/.test(seg)) return { level: "block", reason: "直接写入块设备" };

	// git
	if (head === "git") {
		const sub = tok[1] ?? "";
		if (sub === "push") {
			const forced = tok.some((t) => t === "--force" || t === "-f" || t.startsWith("+"));
			return forced
				? { level: "block", reason: "force push 会覆盖远端历史" }
				: { level: "confirm", reason: "push 会把提交发布到远端" };
		}
		if (sub === "reset" && tok.includes("--hard")) return { level: "confirm", reason: "reset --hard 丢弃未提交改动" };
		if (sub === "clean" && tok.some((t) => /^-[a-zA-Z]*[fdx]/.test(t)))
			return { level: "confirm", reason: "git clean 会删除未跟踪文件" };
	}

	const rm = analyzeRm(tok, cwd);
	if (rm) return rm;

	if (head === "sudo") return { level: "confirm", reason: "sudo 提权执行" };
	if (/^(npm|pnpm|yarn)$/.test(head) && tok[1] === "publish")
		return { level: "confirm", reason: "发布到包仓库，不可撤回" };
	if (head === "gh" && tok[1] === "release") return { level: "confirm", reason: "创建 GitHub release" };
	if (/(^|\s)(chmod|chown)\s+[^;]*777/.test(seg)) return { level: "confirm", reason: "权限改为 777" };

	return { level: "ok", reason: "" };
}

/** 展示用：去掉段首关键字，弹窗里只留真正的命令 */
function stripLeadingText(seg: string): string {
	return seg.replace(/^\s*(?:do|then|else|if|while|until|!|\{|\()\s+/, "").trim();
}

/**
 * heredoc 喂给 **shell** 时正文才是 shell 代码，要继续扫。
 * 喂给 python/node/别的解释器时，正文是另一种语言（程序、测试数据），
 * 当成 shell 扫会误报：实测往 python heredoc 里写一句 `"rm -rf /"` 的断言就被拦。
 */
const CODE_CONSUMERS = /^(?:ba|z|k|da)?sh$/;

/**
 * 去掉 heredoc 正文：`git commit -F - <<'MSG'` 的正文是数据（提交信息、文档），
 * 当成命令扫会误报——实测 commit message 里写一句 `rm -rf /` 的示例就被判成删根目录。
 * 例外：heredoc 喂给 shell/解释器，或管道给 shell 时，正文就是代码，保留。
 */
export function stripHeredocBodies(command: string): string {
	const lines = command.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		out.push(line);
		const m = line.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
		if (!m) continue;
		const delimiter = m[2];
		const body: string[] = [];
		let j = i + 1;
		while (j < lines.length && lines[j].trim() !== delimiter) body.push(lines[j++]);
		const head = tokens(line)[0] ?? "";
		const isCode = CODE_CONSUMERS.test(head) || /\|\s*(?:ba|z|k|da)?sh\b/.test(line);
		if (isCode) out.push(...body);
		i = j; // 结束标记本身不参与判定
	}
	return out.join("\n");
}

/**
 * 整条 bash 命令判定：取所有段里最严重的一档。
 *
 * 不能"首个命中就返回"：`git push && rm -rf /` 会因为第一段是 push 而返回 confirm，
 * 弹窗写着"发布到远端"，点同意执行的却是删根目录——把 block 静默降级成可接受的确认。
 */
export function classifyBash(command: string, cwd: string): Verdict {
	let worst: Verdict = { level: "ok", reason: "" };
	const scan = stripHeredocBodies(command);

	// 需要保留分号，因此必须在分段前判断。
	const forkBomb = scan.match(/(?:^|[\n;|&])\s*(:\(\)\s*\{[^\n]*?\}\s*;\s*:)(?=$|[\s;|&])/);
	if (forkBomb) return { level: "block", reason: "fork bomb", segment: forkBomb[1] };

	// 管道进 shell 要先在整条命令上判断：下面按 | 切段会把这个模式拆碎
	const piped = scan.match(/(curl|wget)[^|]*\|\s*(?:ba|z|k|da)?sh\b/);
	if (piped) worst = { level: "confirm", reason: "把远程内容直接管道进 shell", segment: piped[0] };

	for (const seg of segments(scan)) {
		const v = classifySegment(seg, cwd);
		if (RANK[v.level] > RANK[worst.level]) worst = { ...v, segment: stripLeadingText(seg) };
		if (worst.level === "block") break;
	}
	return worst;
}

const PREVIEW_MAX = 160;

/**
 * 弹窗正文：只显示命中的那一段，并塌成单行 + 截断。
 * 实测问题：多行命令（for 循环 + python -c）整条倒进 confirm 会变成一堵墙，
 * 而用户真正要看的只有 `rm -rf ~/.agents/skills/$n` 这一句。
 */
export function previewCommand(command: string, verdict: Verdict): string {
	const collapse = (s: string) => s.replace(/\s+/g, " ").trim();
	const hit = collapse(verdict.segment ?? command);
	const clipped = hit.length > PREVIEW_MAX ? `${hit.slice(0, PREVIEW_MAX - 1)}…` : hit;
	const lines = command.trim().split("\n").filter((l) => l.trim() !== "");
	const hidden = lines.length > 1 ? `\n\n整条命令 ${lines.length} 行 / ${command.length} 字符，只显示命中的这一段` : "";
	return `▸ ${clipped}${hidden}`;
}

const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg"]);
const SENSITIVE_NAMES = new Set([".git", "node_modules", "auth.json", "mcp-auth.json", "id_rsa", "id_ed25519"]);
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

// Pi 1.11 起保留路径原样；仅旧版会主动改写前导 @ 与 Unicode 空格。
function normalizeWritePath(p: string): string {
	if (process.platform === "win32" && !p.startsWith("//") && !p.includes("\\")) {
		const drive = p.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
		if (drive) p = `${drive[1].toUpperCase()}:\\${(drive[2] ?? "").replaceAll("/", "\\")}`;
	}
	if (p === "~") return homedir();
	if (p.startsWith("~/") || (process.platform === "win32" && p.startsWith("~\\"))) {
		return join(homedir(), p.slice(2));
	}
	return p.startsWith("file://") ? fileURLToPath(p) : p;
}

/** Pi 1.11+ 的 edit 优先匹配原名，其次尝试常见的 macOS 文件名拼写。 */
function editSpellings(input: string): string[] {
	const variants = (name: string) => {
		const nfd = name.normalize("NFD");
		const apostrophe = (value: string) => value.replaceAll("'", "\u2019");
		return [name, name.replace(/ (AM|PM)\./gi, "\u202f$1."), nfd, apostrophe(name), apostrophe(nfd)];
	};
	const forms = (name: string) => [...variants(name), ...variants(name.replace(UNICODE_SPACES, " "))];
	if (!input.startsWith("file://")) return forms(input);
	const url = new URL(input);
	const names = url.pathname.split("/").map(name => forms(decodeURIComponent(name)));
	return [input, ...names[0].slice(1).flatMap((_, i) => {
		const column = i + 1;
		if (names.every(name => name[0] === name[column])) return [];
		url.pathname = names.map(name => encodeURIComponent(name[column]).replace(/%3A/gi, ":")).join("/");
		return [url.href];
	})];
}

/** 按路径组件匹配，避免模板豁免覆盖父目录规则；不解析符号链接。 */
export function classifyWrite(target: string, cwd: string, { legacy = false, edit = false } = {}): Verdict {
	let p: string;
	try {
		const resolveSpelling = (input: string) => {
			const path = normalizeWritePath(input);
			if (!path || path.includes("\0")) throw new Error("Invalid path");
			return isAbsolute(path) ? resolve(path) : resolve(normalizeWritePath(cwd), path);
		};
		p = resolveSpelling(legacy ? target.replace(UNICODE_SPACES, " ").replace(/^@/, "") : target);
		if (edit && !legacy) {
			const candidates = new Set(editSpellings(target).map(resolveSpelling));
			if (candidates.size > 1) {
				for (const candidate of candidates) {
					try { lstatSync(candidate); }
					catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; }
					p = candidate;
					break;
				}
			}
		}
	} catch {
		return { level: "block", reason: "无法解析写入路径" };
	}
	const parts = p.toLowerCase().split(sep);
	if (parts.some((part, i) => SECRET_DIRS.has(part) ||
		(part === ".config" && parts[i + 1] === "gh") ||
		(part === ".docker" && parts[i + 1] === "config.json"))) {
		return { level: "block", reason: `凭据路径，拒绝写入：${p}` };
	}
	const sensitive = parts.some((part, i) => {
		if (SENSITIVE_NAMES.has(part)) return true;
		if (part === ".env" || part === ".envrc") return true;
		if (!part.startsWith(".env.")) return false;
		return i < parts.length - 1 || !/\.(example|sample|template)$/.test(part);
	});
	return sensitive ? { level: "confirm", reason: `敏感路径：${p}` } : { level: "ok", reason: "" };
}
