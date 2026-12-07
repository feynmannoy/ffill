import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGitStatus } from "./git-status.ts";

const clean = { branch: "main", staged: 0, modified: 0, untracked: 0, conflicts: 0, ahead: 0, behind: 0 };

test("Git 分别计数暂存、未暂存、未跟踪、冲突及本地上游差异", () => {
	const output = [
		"# branch.oid 123456789abcdef", "# branch.head main", "# branch.upstream origin/main", "# branch.ab +5 -6",
		"1 M. N... staged", "1 .M N... modified", "1 MM N... both", "2 R. N... renamed", "? old-path-not-a-record",
		"u UU N... conflict", "? line\nbreak", "? untracked dir/", "",
	].join("\0");
	assert.deepEqual(parseGitStatus(output), { branch: "main", staged: 3, modified: 2, untracked: 2, conflicts: 1, ahead: 5, behind: 6 });
});

test("干净、未提交、分离 HEAD 和无 Git 仓库不显示假的变更", () => {
	assert.deepEqual(parseGitStatus("# branch.oid (initial)\0# branch.head main\0"), clean);
	assert.deepEqual(parseGitStatus("# branch.oid 123456789abcdef\0# branch.head (detached)\0"), { ...clean, branch: "@1234567" });
	assert.equal(parseGitStatus(""), undefined);
});
