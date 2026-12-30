import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const bridge = process.argv[2];
if (!bridge) throw Error("用法：node extensions/guard/pis-integration.mjs /path/to/pi-web/extensions/web-bridge.ts");
const work = await realpath(await mkdtemp(join(tmpdir(), "guard-pis-")));
const tmuxName = `guard-test-${randomUUID()}`, path = join(work, "bridge.sock");
const cwd = fileURLToPath(new URL(".", import.meta.url));
const tmux = (...args) => execFileSync("tmux", ["-L", tmuxName, "-f", "/dev/null", ...args], { encoding: "utf8" });
const pane = () => tmux("capture-pane", "-p", "-t", "guard");
const server = createServer();
const frames = [];
let peer, sequence = 0;
async function until(label, check) {
	for (let i = 0; i < 200; i++) {
		const value = check();
		if (value) return value;
		await sleep(50);
	}
	assert.fail(`${label}\n${pane()}`);
}
const snapshot = () => frames.findLast(frame => frame.type === "state")?.snapshot;
async function command(type, fields) {
	const request = ++sequence;
	peer.write(JSON.stringify({ type, request, session: snapshot().session, ...fields }) + "\n");
	return until(`等待 ${type} 回执`, () => frames.find(frame => frame.type === "ack" && frame.request === request));
}
const pushPreview = "▸ git push origin main";
async function ask(text, detail = `工作目录：${work}\n\ngit push origin main`, preview = pushPreview) {
	const old = snapshot().round;
	assert.equal((await command("prompt", { text })).error, undefined);
	const current = await until("等待真实 Guard 发布选择", () => {
		const next = snapshot();
		return next.round > old && next.choice && next;
	});
	await until("同一个终端确认已打开", () => pane().includes(preview));
	assert.equal(current.choice.detail, detail);
	return current.choice;
}
function select(choice, optionId) {
	return command("choice", { round: choice.round, choiceId: choice.id, optionId });
}
async function finished(choice, status, optionId, preview = pushPreview) {
	const next = await until("等待终端提示关闭且本轮结束", () => {
		const latest = snapshot();
		return latest.status === "idle" && latest.choiceReceipt?.choice.id === choice.id && latest;
	});
	assert.deepEqual(next.choiceReceipt.outcome, optionId ? { status, optionId } : { status });
	await until("终端已移除同一个确认框", () => !pane().includes(preview));
	return next.items.find(item => item.tool?.id === choice.toolCallId)?.text;
}
try {
	const connection = once(server, "connection", { signal: AbortSignal.timeout(15000) });
	await once(server.listen(path), "listening");
	tmux("new-session", "-d", "-s", "guard", "-x", "100", "-y", "36", "-c", work,
		"-e", `PI_CODING_AGENT_DIR=${join(work, "agent")}`, "-e", `PIS_WEB_SOCKET=${path}`,
		process.env.PI_TEST_BIN || "pi", "--offline", "--no-session", "--no-mcp", "--no-extensions",
		"-e", join(cwd, "pis-fixture.ts"), "-e", join(cwd, "index.ts"), "-e", resolve(bridge),
		"--model", "pis-fixture/deterministic");
	[peer] = await connection;
	createInterface({ input: peer }).on("line", line => frames.push(JSON.parse(line)));
	await until("等待真实 Pi 启动", snapshot);
	const web = await ask("approve-from-web");
	assert.equal((await select(web, "allow")).error, undefined);
	assert.equal(await finished(web, "selected", "allow"), "FIXTURE_BASH_RAN");
	assert.ok((await select(web, "allow")).error);

	const compoundPreview = "▸ git reset --hard HEAD";
	const compound = await ask("approve-compound-from-web", `工作目录：${work}\n\ngit reset --hard HEAD && printf '%s' later`, compoundPreview);
	assert.equal((await select(compound, "allow")).error, undefined);
	assert.equal(await finished(compound, "selected", "allow", compoundPreview), "FIXTURE_BASH_RAN");

	const mcpPreview = "mcp__fixture__change 声明为破坏性操作";
	const mcp = await ask("approve-mcp-from-web", "工具：mcp__fixture__change", mcpPreview);
	assert.equal((await select(mcp, "allow")).error, undefined);
	assert.equal(await finished(mcp, "selected", "allow", mcpPreview), "FIXTURE_MCP_RAN");

	const terminal = await ask("deny-from-terminal");
	tmux("send-keys", "-t", "guard", "Down", "Enter");
	assert.match(await finished(terminal, "selected", "deny"), /用户拒绝/);
	assert.ok((await select(terminal, "allow")).error);

	const cancelled = await ask("abort-from-web");
	assert.equal((await command("abort", { round: cancelled.round })).error, undefined);
	assert.notEqual(await finished(cancelled, "cancelled"), "FIXTURE_BASH_RAN");
	assert.ok((await select(cancelled, "allow")).error);
	console.log("真实 Pi / Guard：普通 push、组合 Bash、破坏性 MCP 可双端审批；终端拒绝和停止均关闭同一提示。未执行实际操作。");
} finally {
	peer?.destroy(); server.close();
	spawnSync("tmux", ["-L", tmuxName, "kill-server"], { stdio: "ignore" });
	await rm(work, { recursive: true, force: true });
}
