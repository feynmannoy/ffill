import { execFile } from "node:child_process";

export interface GitStatus {
	branch: string;
	staged: number;
	modified: number;
	untracked: number;
	conflicts: number;
	ahead: number;
	behind: number;
}

/** Porcelain v2 的 -z 格式不会把文件名中的换行当作记录；重命名还有一条旧路径。 */
export function parseGitStatus(output: string): GitStatus | undefined {
	const status: GitStatus = { branch: "", staged: 0, modified: 0, untracked: 0, conflicts: 0, ahead: 0, behind: 0 };
	let oid = "";
	const records = output.split("\0");
	for (let i = 0; i < records.length; i++) {
		const record = records[i];
		if (record.startsWith("# branch.head ")) status.branch = record.slice(14);
		else if (record.startsWith("# branch.oid ")) oid = record.slice(13);
		else if (record.startsWith("# branch.ab ")) {
			const match = record.match(/^# branch\.ab \+(\d+) -(\d+)$/);
			if (match) [status.ahead, status.behind] = [Number(match[1]), Number(match[2])];
		} else if (record.startsWith("? ")) status.untracked++;
		else if (record.startsWith("u ")) status.conflicts++;
		else if (record.startsWith("1 ") || record.startsWith("2 ")) {
			if (record[2] !== ".") status.staged++;
			if (record[3] !== ".") status.modified++;
			if (record[0] === "2") i++;
		}
	}
	if (status.branch === "(detached)") status.branch = oid ? `@${oid.slice(0, 7)}` : "detached";
	return status.branch ? status : undefined;
}

export function readGitStatus(cwd: string, signal?: AbortSignal): Promise<GitStatus | undefined> {
	return new Promise((resolve) => {
		execFile("git", ["-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch", "--ahead-behind", "-z", "--untracked-files=normal"], {
			cwd, signal, timeout: 1000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
		}, (error, output) => resolve(error ? undefined : parseGitStatus(output)));
	});
}

/** 离开会话时停止轮询并取消还在运行的只读查询。渲染本身不调用 Git。 */
export function watchGitStatus(cwd: string, publish: (status: GitStatus | undefined) => void): () => void {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let previous: string | undefined;
	async function refresh() {
		const status = await readGitStatus(cwd, controller.signal);
		if (controller.signal.aborted) return;
		const key = JSON.stringify(status);
		if (key !== previous) {
			previous = key;
			publish(status);
		}
		timer = setTimeout(refresh, status ? 2500 : 10000);
		timer.unref();
	}
	void refresh();
	return () => {
		controller.abort();
		clearTimeout(timer);
	};
}
