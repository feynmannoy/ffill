import assert from "node:assert/strict";
import { test } from "node:test";
import { codemodeBashSummary, commandLines, formatDuration, stepTitle, summarizeOutcome } from "./summarize.ts";

test("标题：bash 说人话，其余工具是工具名 + 文件名", () => {
	assert.equal(stepTitle("bash", { command: "npm   test\n--watch" }), "npm test · --watch");
	// 路径只留最后一段，目录再长也不进标题
	assert.equal(stepTitle("read", { path: "/workspace/example/docs/architecture/adr/README.md" }), "read README.md");
	assert.equal(stepTitle("read", { path: "~/example/AGENTS.md", offset: 120, limit: 60 }), "read AGENTS.md");
	assert.equal(stepTitle("edit", { path: "src/renderer/components/PracticePanel.tsx", oldText: "a" }), "edit PracticePanel.tsx");
	assert.equal(stepTitle("write", { path: "a/b.md", content: "x" }), "write b.md");
	// 目录结尾的斜杠不算文件名
	assert.equal(stepTitle("ls", { path: "/workspace/example/" }), "ls example");
	// 没有 path 就只剩名字
	assert.equal(stepTitle("grep", { pattern: "TODO" }), "grep");
	assert.equal(stepTitle("find", { pattern: "*.ts" }), "find");
	assert.equal(stepTitle("ls", {}), "ls");
	assert.equal(stepTitle("subagent", { prompt: "review the diff" }), "subagent");
	assert.equal(stepTitle("mcp__x", {}), "mcp__x");
	assert.equal(stepTitle("", {}), "tool");
});

test("bash 无意图：程序名 + 短参数，长参数和路径一律不进标题", () => {
	const cmd = `cd /workspace/example && npm run verify 2>&1 | grep -E "Test Files|Tests " | head -3; FOO=1 npm run smoke`;
	const summary = stepTitle("bash", { command: cmd });
	assert.equal(summary, "cd · npm run verify · grep -E · +2");
	assert.doesNotMatch(summary, /Users|Test Files|smoke/);

	// 短参数留，路径 / 长参数 / 重定向丢
	assert.equal(stepTitle("bash", { command: "sleep 10" }), "sleep 10");
	assert.equal(stepTitle("bash", { command: "head -3 docs/very/long/file.md" }), "head -3");
	assert.equal(stepTitle("bash", { command: "python3 docs/build.py --fast" }), "python3");
	assert.equal(stepTitle("bash", { command: "ls -la ~/plum" }), "ls -la");
	assert.equal(stepTitle("bash", { command: "npm test 2>&1" }), "npm test");
	// 最多两个参数
	assert.equal(stepTitle("bash", { command: "docker run -it --rm alpine" }), "docker run -it");
});

test("bash 标题中的转义引号不会提前结束引号范围", () => {
	// 含反斜杠的参数按原规则不进标题，但后续命令仍要识别出来。
	assert.equal(stepTitle("bash", { command: String.raw`echo "a\"|b" && pwd` }), "echo · pwd");
});

test("heredoc 单独标注，不再把正文塞进标题", () => {
	const cmd = "cd /tmp && python3 - <<'PY'\np='docs/x.md'\nprint(1)\nPY";
	assert.equal(stepTitle("bash", { command: cmd }), "cd · python3 - ⟨heredoc⟩");
});

test("heredoc 结束后继续摘要后续命令", () => {
	const command = "cat <<-'FIRST' <<SECOND\n\techo hidden\n\tFIRST\npwd\nSECOND\nprintf done";
	assert.equal(stepTitle("bash", { command }), "cat ⟨heredoc⟩ · printf done");
	assert.deepEqual(commandLines(command), command.replace(/\t/g, "  ").split("\n"));
	assert.equal(stepTitle("bash", { command: "printf '<<EOF'\npwd" }), "printf '<<EOF' · pwd");
	assert.equal(stepTitle("bash", { command: "cat <<<text\npwd" }), "cat · pwd");
});

test("Bash strips the Intent label without changing the title or command", () => {
	const command = "# Intent: 验证 Intent: 正文\ncd /tmp && npm test";
	assert.equal(stepTitle("bash", { command }), "验证 Intent: 正文");
	assert.deepEqual(commandLines(command), command.split("\n"));
	assert.equal(stepTitle("bash", { command: "# Intent:\ncd /tmp && npm test" }), "cd · npm test");
	assert.equal(stepTitle("bash", { command: "# Intent documentation\ncd /tmp" }), "Intent documentation");
	assert.equal(stepTitle("bash", { command: "# Intention : 跑测试\nnpm test" }), "跑测试");
});

test("codemode Bash 复用 Bash 摘要；预览截断时不猜测", () => {
	assert.equal(codemodeBashSummary(JSON.stringify({ command: "# Intention : 跑测试\nnpm test" })), "· 跑测试");
	assert.equal(codemodeBashSummary(JSON.stringify({ command: "cd /tmp && npm test" })), "· cd · npm test");
	for (const args of ['{"command":"# Intent: incomplete...', '{"command":null}', '']) {
		assert.equal(codemodeBashSummary(args), args);
	}
});

test("首行 # 意图 注释优先当标题（前缀不显示）", () => {
	const cmd = "# 意图：验证文案页 DOM 断言\ncd /tmp && npm run verify";
	assert.equal(stepTitle("bash", { command: cmd }), "验证文案页 DOM 断言");
	// 半角冒号、无空格、普通注释都认
	assert.equal(stepTitle("bash", { command: "#意图:验证\ncd /tmp" }), "验证");
	assert.equal(stepTitle("bash", { command: "# 顺手清掉临时文件\nrm -rf /tmp/x" }), "顺手清掉临时文件");
	// 前面多一个空行也认
	assert.equal(stepTitle("bash", { command: "\n# 意图：带空行\ncd /tmp" }), "带空行");
	// 空格分隔的写法也去掉前缀
	assert.equal(stepTitle("bash", { command: "# 意图 空格分隔\ncd /tmp" }), "空格分隔");
	// 只删开头的标签，正文里的“意图”不动
	assert.equal(stepTitle("bash", { command: "# 意图：修正\n意图不明的分支\ncd /tmp" }), "修正");
	// CRLF 命令也认（模型可能吐 \r\n）
	assert.equal(stepTitle("bash", { command: "# 意图：修正\r\ncd /tmp\r\n" }), "修正");
	// 只有标签没有正文时，退回命令摘要
	assert.equal(stepTitle("bash", { command: "# 意图：\ncd /tmp && npm test" }), "cd · npm test");
	// 没有注释就走命令摘要
	assert.equal(stepTitle("bash", { command: "cd /tmp && npm test" }), "cd · npm test");
	// 注释缩进不合法（在命令后面）不算意图
	assert.equal(stepTitle("bash", { command: "cd /tmp && npm test\n# 注释" }), "cd · npm test");
});

test("展开用的完整命令带行数上限", () => {
	const cmd = Array.from({ length: 20 }, (_, i) => `echo ${i}`).join("\n");
	const lines = commandLines(cmd);
	assert.equal(lines.length, 13);
	assert.equal(lines[0], "echo 0");
	assert.equal(lines.at(-1), "… (+8 lines)");
	assert.deepEqual(commandLines("echo hi"), ["echo hi"]);
});

test("耗时徽标", () => {
	assert.equal(formatDuration(320), "320ms");
	assert.equal(formatDuration(1200), "1.2s");
	assert.equal(formatDuration(undefined), undefined);
	assert.equal(formatDuration(Number.NaN), undefined);
	assert.equal(formatDuration(-1), undefined);
});

test("成功：摘要取首个非空行并附行数", () => {
	const out = summarizeOutcome({
		content: [{ type: "text", text: "\n\nPASS a\nPASS b\n" }],
		isError: false,
	});
	assert.equal(out.brief, "PASS a  (+1)");
	assert.deepEqual(out.body, ["", "", "PASS a", "PASS b", ""]);
});

test("失败：摘要仍是首个非空行", () => {
	const out = summarizeOutcome({ content: [{ type: "text", text: "error: exit 1" }] });
	assert.equal(out.brief, "error: exit 1");
});

test("空输出有占位文案", () => {
	assert.equal(summarizeOutcome({ content: [] }).brief, "(no output)");
	assert.equal(summarizeOutcome(undefined).brief, "(no output)");
});

test("文件类工具的摘要报行数，不报文件内容", () => {
	const out = summarizeOutcome({ content: [{ type: "text", text: "import a\nimport b\n\nconst x = 1" }] }, "read");
	assert.equal(out.brief, "3 lines");
	assert.equal(out.body.length, 4);
	const bash = summarizeOutcome({ content: [{ type: "text", text: "import a\nimport b" }] }, "bash");
	assert.equal(bash.brief, "import a  (+1)");
});

test("回车与制表符不会带进框里", () => {
	const out = summarizeOutcome({ content: [{ type: "text", text: "进度 50%\r进度 100%\n\ta\tb" }] });
	assert.ok(!out.body.join("\n").includes("\r"));
	assert.ok(!out.body.join("\n").includes("\t"));
	assert.equal(out.body[0], "进度 50%进度 100%");
});

test("非 text 内容块被忽略", () => {
	const out = summarizeOutcome({
		content: [{ type: "image", text: undefined }, { type: "text", text: "ok" }],
	});
	assert.equal(out.brief, "ok");
});

test("超长输出截断并标注剩余行数", () => {
	const lines = Array.from({ length: 500 }, (_, i) => `line ${i}`);
	const out = summarizeOutcome({ content: [{ type: "text", text: lines.join("\n") }] });
	assert.equal(out.body.length, 401);
	assert.equal(out.body.at(-1), "… (+100 more lines)");
	assert.equal(out.body[399], "line 399");
});
