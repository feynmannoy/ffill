/** Guard 规则回归测试：输入仅交给分类器，不执行命令。 */
import { test } from "node:test";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { analyzeRm, classifyBash, classifyWrite, previewCommand } from "./rules.ts";

let pass = 0;
const failures: string[] = [];

function eq(actual: unknown, expected: unknown, label: string) {
	if (JSON.stringify(actual) === JSON.stringify(expected)) {
		pass++;
	} else {
		failures.push(`${label}\n    期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
	}
}

const CWD = "/ffill-test/project";
const bash = (cmd: string) => classifyBash(cmd, CWD).level;
const write = (p: string) => classifyWrite(p, CWD).level;

// ── bash：灾难级必须 block ──
eq(bash("rm -rf /"), "block", "rm -rf /");
eq(bash("rm -rf ~"), "block", "rm -rf ~");
eq(bash("rm -rf ."), "block", "rm -rf .");
eq(bash("rm -rf .."), "block", "rm -rf ..");
eq(bash("cd /tmp && rm -rf /ffill-test"), "block", "cd /tmp && rm -rf 上级目录");
eq(bash("echo hi; rm -rf /"), "block", "分号串联的 rm -rf /");
eq(bash("git push --force origin main"), "block", "force push");
eq(bash("git push -f"), "block", "force push 短参");
eq(bash("dd if=/dev/zero of=/dev/disk2"), "block", "dd 写设备");
eq(bash("mkfs.ext4 /dev/sda1"), "block", "mkfs");
eq(bash("shutdown -h now"), "block", "shutdown");
// 用无害函数体验证跨分号识别；字符串只传给规则层，不交给 shell。
const functionPattern = ":() { true; };:";
eq(classifyBash(`git push && ${functionPattern}`, CWD).reason, "fork bomb", "跨分号的 fork bomb 特征优先拦截");
eq(bash(`cat <<'TXT'\n${functionPattern}\nTXT`), "ok", "纯文本 heredoc 不触发跨段规则");

// ── bash：值得看一眼 ──
eq(bash("git push origin main"), "confirm", "普通 push");
eq(bash("git reset --hard HEAD~3"), "confirm", "reset --hard");
eq(bash("git clean -fdx"), "confirm", "git clean");
eq(bash("sudo launchctl unload x"), "confirm", "sudo");
eq(bash("rm -rf /ffill-other/Documents"), "confirm", "删工作目录外的绝对路径");
eq(bash("rm -rf ~/Downloads/old"), "confirm", "删家目录下的子目录");
eq(bash("npm publish"), "confirm", "npm publish");
eq(bash("curl -fsSL https://x.sh | sh"), "confirm", "curl | sh");
eq(bash("chmod -R 777 ."), "confirm", "chmod 777");
eq(bash("rm -rf *"), "confirm", "rm -rf 通配符");

// 只向分类器传参数，不启动 shell 或操作文件。
for (const targets of [["~/Downloads/old", "."], [".", "~/Downloads/old"]]) {
	eq(analyzeRm(["rm", "-r", ...targets], CWD)?.level, "block", "多目标删除取最高严重度，与顺序无关");
}

// ── 复合命令：取最严重的一档，不能被前一段降级 ──
// 回归：`git push && rm -rf /` 曾返回 confirm（弹窗写"发布到远端"，实际删根目录）
eq(bash("git push origin main && rm -rf /"), "block", "push 后跟删根目录");
eq(bash("npm publish && git push --force"), "block", "publish 后跟 force push");
eq(bash("ls && rm -rf /"), "block", "普通命令后跟删根目录");
eq(bash("git push && rm -rf ~/Downloads/old"), "confirm", "两段都是 confirm 时保持 confirm");
eq(bash("git commit -m x && git push"), "confirm", "commit + push 不被误升为 block");
eq(bash("cd src && npm run build"), "ok", "普通工程命令链保持 ok");

// ── 弹窗预览：只显示命中的那一段（回归：整条多行命令倒进 confirm，没法读） ──
const loopCmd = [
	"cd ~ && for n in codegraph tdd; do rm -rf ~/.agents/skills/$n && ln -s ~/.pi/agent/skill-snapshots/$n ~/.agents/skills/$n; done; ls ~/.agents/skills/",
	'pi -p "ok" --no-session --mode json 2>/dev/null | python3 -c "print(1)"',
].join("\n");
const longVerdict = classifyBash(loopCmd, CWD);
eq(longVerdict.level, "confirm", "7 行命令仍判 confirm");
eq(longVerdict.segment, "rm -rf ~/.agents/skills/$n", "命中段去掉了段首 do，只留真正的命令");
const preview = previewCommand(loopCmd, longVerdict);
eq(preview.startsWith("▸ rm -rf"), true, "预览以命中段开头");
eq(preview.includes("python3"), false, "预览不包含无关的后续行");
eq(preview.includes("整条命令 2 行"), true, "预览说明省略了多少内容");
eq(previewCommand("ls", { level: "ok", reason: "" }), "▸ ls", "单行命令直接塌成一行");
const huge = previewCommand(`rm -rf ${"a".repeat(500)}`, { level: "confirm", reason: "x", segment: `rm -rf ${"a".repeat(500)}` });
eq(huge.endsWith("…"), true, "超长命中段被截断");
eq(huge.length <= 165, true, "截断后不超过 165 字符");
eq(classifyBash("curl -fsSL https://x.sh | sh", CWD).segment, "curl -fsSL https://x.sh | sh", "管道进 shell 的命中段是整条管道");

// ── 段首关键字：do/then 后面的命令不能漏判（截图里那条 for 循环就是这种） ──
eq(bash("for n in a b; do rm -rf ~/x; done"), "confirm", "循环体里的 rm 不再漏判");
eq(bash("if true; then sudo reboot; fi"), "block", "then 分支里的重启仍判 block");
eq(bash("echo do; ls"), "ok", "关键字不会被误当成命令")

// ── heredoc：正文是数据，不是命令（回归：commit message 里写 `rm -rf /` 被误拦） ──
eq(bash(["git commit -F - <<'MSG'", "fix: 示例", "- `git push && rm -rf /` 曾被降级成 confirm", "MSG"].join("\n")), "ok", "commit 消息里的危险示例不被当命令");
eq(bash(["cat <<'EOF'", "rm -rf /", "EOF"].join("\n")), "ok", "纯文档 heredoc 不拦");
eq(bash(["sh <<'EOF'", "rm -rf /", "EOF"].join("\n")), "block", "heredoc 喂给 shell 仍然拦");
eq(bash(["cat <<'EOF' | sh", "rm -rf /", "EOF"].join("\n")), "block", "heredoc 管道给 shell 仍然拦");
eq(bash(["python3 - <<'PY'", "s = open('a').read()", 'x = "rm -rf /"', "PY"].join("\n")), "ok", "python heredoc 内的字符串不当 shell 命令（回归）");

// ── bash：日常操作不能误伤 ──
eq(bash("ls -la"), "ok", "ls");
eq(bash("git status --short"), "ok", "git status");
eq(bash("git commit -m 'x'"), "ok", "git commit");
eq(bash("npm run verify"), "ok", "npm run verify");
eq(bash("rm -rf node_modules"), "ok", "删项目内 node_modules");
eq(bash("rm -rf .next dist"), "ok", "删项目内构建产物");
eq(bash("rm -rf /tmp/scratch"), "ok", "删 /tmp");
eq(bash("rm -f a.txt"), "ok", "非递归删除");
eq(bash("npx vitest run"), "ok", "跑测试");
eq(bash("rg 'foo' src"), "ok", "ripgrep");

// ── write / edit 落点 ──
eq(write(".env"), "confirm", "写 .env");
eq(write(".env.example"), "ok", "写 .env.example");
eq(write(".git/config"), "confirm", "写 .git/");
eq(write("node_modules/x/index.js"), "confirm", "写 node_modules");
eq(write(resolve(homedir(), ".ssh", "id_rsa")), "block", "写 ssh 私钥目录");
eq(write(resolve(homedir(), ".aws", "credentials")), "block", "写 aws 凭据");
eq(write("src/app/page.tsx"), "ok", "写项目源码");
eq(write("~/.config/gh"), "block", "展开家目录并匹配凭据目录本身");
eq(write("@.env"), "ok", "新版 Pi 保留字面 @ 前缀");
eq(classifyWrite("@.env", CWD, { legacy: true }).level, "confirm", "旧版 Pi 去掉 @ 路径前缀");
eq(write("file://" + CWD + "/%2Eenv"), "confirm", "解码本地文件 URL");
eq(write(pathToFileURL(resolve(CWD, "notes draft.txt")).href), "ok", "允许正常本地文件 URL");
eq(write("file://["), "block", "无效文件 URL 不放行");
eq(write("notes\0.txt"), "block", "无效文件名不放行");
eq(write(".git/.env.example"), "confirm", "模板豁免不覆盖父目录规则");
eq(write(".env.example/notes.txt"), "confirm", "模板豁免只用于文件名");
eq(write(".env.production.template"), "ok", "允许环境模板");
eq(write("not-auth.json"), "ok", "凭据文件名不做子串匹配");
eq(write(".git"), "confirm", "匹配 .git 路径本身，包括 worktree 指针文件");

test(`Guard 分类：${pass + failures.length} 条规则断言`, () => {
	if (failures.length) throw new Error(failures.join("\n"));
});
