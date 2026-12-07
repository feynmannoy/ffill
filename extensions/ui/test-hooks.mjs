/**
 * 让 node 在 pi 之外也能解析 @earendil-works/* 这些宿主提供的包。
 * pi 运行时由它自己的模块映射负责，这里只服务测试。
 *
 * 只接管顶层包名（@earendil-works/xxx），子路径交给 node 自己的解析，
 * 否则 packages 内部的相对解析会被错误改写。
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import module from "node:module";
import { pathToFileURL } from "node:url";

// 测试默认与用户的 Pi 状态（凭据、缓存等）隔离；允许端到端测试指定目录。
process.env.PI_CODING_AGENT_DIR ??= mkdtempSync(join(tmpdir(), "step-frames-test-agent-"));

const managedRoot = process.env.PI_MANAGED_INSTALL_ROOT ?? join(homedir(), ".pi", "agent", "install");
const hostNodeModules = process.env.PI_TEST_HOST_NODE_MODULES ?? join(
	managedRoot, "releases", readFileSync(join(managedRoot, "current-version"), "utf8").trim(), "node_modules",
);
const entryCache = new Map();

/** 按 package.json 的 exports/main 找入口：ESM 不支持目录导入。 */
function entryOf(specifier) {
	const cached = entryCache.get(specifier);
	if (cached) return cached;
	const dir = join(hostNodeModules, specifier);
	const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	const relative = pkg.exports?.["."]?.import ?? pkg.module ?? pkg.main ?? "index.js";
	const entry = pathToFileURL(join(dir, relative)).href;
	entryCache.set(specifier, entry);
	return entry;
}

module.registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "typebox" || /^@earendil-works\/[^/]+$/.test(specifier)) {
			return nextResolve(entryOf(specifier), context);
		}
		return nextResolve(specifier, context);
	},
});
