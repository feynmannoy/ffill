# Subagent

把一个自包含的任务交给独立上下文的子代理执行，只把最终报告带回主会话。角色是 Markdown 文件，工具只有一个 `subagent`。

## 来源

fork 自 [`mjakl/pi-subagent`](https://github.com/mjakl/pi-subagent) **v4.0.0**（commit `ae40ab0`，2026-12-08），MIT。

- 上游文档原本在 [`UPSTREAM-README.md`](UPSTREAM-README.md)，逐条覆盖每个参数和环境变量。
- 上游维护者的仓库约定在 [`UPSTREAM-AGENTS.md`](UPSTREAM-AGENTS.md)。
- 本目录**没有改动上游的调度/进程/会话逻辑**。ffill 添加了展示层（`ui/`）和包内角色，并由根 `package.json` 的 `pi.extensions` 统一装载，不再保留上游 `package.json`/`package-lock.json`/`repro/`。
- 改动集中在 `index.ts` 的五处接线（tracker / 快捷键 / 两个紧凑渲染器 / 会话生命周期 / 工具的按需激活与 `/subagent` 命令）、新增的 `ui/` 目录，以及 `contract.ts` 里角色清单的精简规则（只保留 use-when 触发句 + 截断 hint）；`runner.ts`、`session-*.ts`、`output.ts` 与上游逐字一致。
- 同步上游时：覆盖上述未改文件，再把 `index.ts` 的五处接线、`contract.ts` 的精简规则，以及 `agents.ts` 中包内角色的合并规则补回去。

## 在 ffill 里的位置

| 项目 | 值 |
| --- | --- |
| 扩展入口 | `./extensions/subagent/index.ts` |
| 注册的工具 | `subagent`（默认**未激活**；启用 Pi 的 `tool_search` 后模型可按需加载，也可用 `/subagent` 手动开启） |
| 角色目录 | [包内 `roles/*.md`](roles/)、`~/.pi/agent/agents/*.md`、最近的可信 `.pi/agents/*.md` |
| 新增宿主依赖 | `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`（已加进根 `package.json` 的 peerDependencies） |

## 界面（ffill 适配）

上游把结果画在主会话里的完整卡片，这里改成「主会话只留两行 + 状态栏提示 + 快捷键面板」。模型拿到的工具结果内容**一个字都没变**，改的只是显示。

### 状态栏

状态行最右多一段灰绿色小字，位置在 `… · cache in: 171.6k · ⠋ 2/3 sub`：

- 有任务在跑：`⠋ 2/3 sub`，每秒 8 帧的转圈；
- 全跑完：`3 sub`（本次会话累计条数）；
- 一条记录都没有：整段隐藏。

### 面板与快捷键

- 主会话里不再展开卡片。装了 ffill/ui 时，subagent 跟其它工具一样套蓝灰色圆角框，折叠只留一行结果摘要；没装 ui 时退回自带的紧凑渲染。只有快捷键注册成功时才显示 `Ctrl+P` 提示。
- 快捷键弹出浮动面板：居中、固定占终端高度 80%（不随内容伸缩），左三右七；标题只有 `subagents · 1/2 done`，转圈只出现在列表里运行中的那一条；左栏是「编号 + 角色 + 状态 + 耗时」列表，右栏直接复用上游那张卡片（`render.ts` 原样调用，不重画），运行中看尾部，结束后看头部；`↑↓/jk` 选择，`enter` 或空格切换展开；按 `esc`/`q` 关闭，注册了 `Ctrl+P` 时也可再按一次关闭。
- 面板里的文字全部是英文（`subagents · 1/2 done`、`↑↓ select · enter expand · esc close`），状态栏段也是（`⠋ 1/2 sub`）。
- 也可以用 `/subagent-list` 命令打开（非 TUI 模式下退化为一条 text 通知）。两个命令各管一件事：`/subagent` 是委派开关，`/subagent-list` 看运行记录。
- 面板只为**本次会话**的记录服务，关掉 pi 就没了；命名会话（`session:`）的子会话仍在磁盘上，可用 `pi -r` 打开。

#### 启用 Ctrl+P

`ffill` 只在 Pi 和用户键位配置都未占用 `Ctrl+P` 时注册它。键被占用时不注册任何面板快捷键，仍可用 `/subagent-list`，无需修改配置。

若要启用 `Ctrl+P`，在 `~/.pi/agent/keybindings.json` 让出该键，再运行 `/reload`。例如，禁用正反向模型循环，并把两个选择器内的动作改绑到其他键：

```json
{
  "app.model.cycleForward": [],
  "app.model.cycleBackward": [],
  "app.session.togglePath": "ctrl+alt+p",
  "app.models.toggleProvider": "ctrl+alt+p"
}
```

其中 `app.model.cycleBackward` 只用于顺便禁用反向循环，不是释放默认 `Ctrl+P` 的必要条件。`/model` 和 `Ctrl+L` 仍可手动选模型。

### 与 ffill/ui 的关系

两边**互不 import、可各自单独安装**，只靠 `globalThis` 上的两个 Symbol 说话：

| Symbol | 提供方 | 内容 |
| --- | --- | --- |
| `ffill.footer.segments.v1` | subagent | `Map<id, () => string \| null>`，ui 每次重绘时取一次 |
| `ffill.footer.host.v1` | ui | `{ requestRender() }`，subagent 用它触碰重绘驱动动画 |

- 没装 ui：subagent 退回 `ctx.ui.setStatus()`，Pi 默认 footer 里照样看得到 `⠋ 1/1 sub`，只是不分颜色、不在状态行末尾。
- 没装 subagent：ui 的段注册表为空，状态行与以前逐字一致（有测试卡住这一点）。
- 面板完全不依赖 ui；ui 的 step-frames 对 `subagent` 是 `skip`，不会把两行套框。

## 用法

角色文件 = YAML frontmatter + 系统提示正文：

```markdown
---
name: code-reviewer
description: 审查改动中的逻辑错误、边界情况和一致性
tools: read, grep, find, ls
model: openai/gpt-5.2
thinking: high
---

你是一个严格的代码审查者。给出文件路径和行号，不要泛泛而谈。
```

工具加载后，主代理会在工具描述里看到一行一角色的精简清单。需要时它自己调用：

```json
{ "calls": [{ "agent": "code-reviewer", "prompt": "审查 src/auth.ts 的改动" }] }
```

要点：

- **父会话上下文**：调用显式指定的 `initialContext` 优先，其次读取角色 frontmatter 的 `defaultInitialContext: empty | parent`，没配置则用 `empty`。包内只有 `planner` 默认 `parent`，会复制调用时的父会话历史；任务已自包含时可显式传 `initialContext: "empty"`。子任务的 prompt 仍应明确任务和范围。
- **命名会话**（`session: "review-auth"`）可以把同一个子代理的对话续下去，但它只在父会话已持久化、且该角色+cwd 组合下有效。首次创建时遵循上述上下文配置；续用时只保留子会话自己的历史，不重新复制父会话。
- 一次最多 8 个 call，并发 4；默认委派深度 3 层，循环委派默认拦截。
- 包内默认提供 `explore`、`planner`、`code-reviewer`、`researcher` 和 `tester`，不会复制到个人目录。`agents/oracle.md` 仍只是示例。
- 同名时 **可信项目 > 个人 > 包内**；角色私有的内联子代理仍只对其所属角色可见，并优先于同名普通角色。只有包内、个人和可信项目都没有可用角色时，才保留上游创建个人起步角色的行为。
- 包内角色默认继承主会话模型。`researcher` 的网页查询依赖 ffill Web Tools；`explore` 在没有 CodeGraph 索引时使用文本搜索。

### 三个可调项（一般不用动）

| 开关 | 默认 | 作用 |
| --- | --- | --- |
| `--subagent-max-depth <n>` / `PI_SUBAGENT_MAX_DEPTH` | `3` | 子代理还能不能再往下派 |
| `--no-subagent-prevent-cycles` / `PI_SUBAGENT_PREVENT_CYCLES` | 开启 | 拦截 A→B→A 的循环委派 |
| `PI_SUBAGENT_DENY_AGENTS` | 空 | JSON 数组，禁止主代理调用的角色名 |

## 按需加载与上下文成本

精简规则（`contract.ts`）：角色清单里每个角色只留**触发句**，不再粘整段 description——取句子里以 `Use`/`Prefer` 开头的那句（没有就取首句），硬上限 160 字符；`sessionHint` 也截到 120 字符。本机 5 个角色从 1586 字符降到 713 字符（约 397 → 178 tokens）。

角色文件仍在启动时扫描。默认不声明 `subagent` 的工具 schema 和角色清单，也不自动开启 `tool_search`。使用 `pi --tools +tool_search`，或在 `settings.json` 中设置 `"defaultTools": ["+tool_search"]`，即可开启 Pi 的工具发现。`tool_search` 已激活且有可用角色时，扩展会提示模型在同一轮搜索并加载 `subagent`，再从工具描述中选择角色。

- `/subagent`：仍可手动开启，不触发模型请求。已经加载时执行会关闭委派，模型不能重新搜索或通过 codemode 调用，同一会话 `/reload` 后仍保持关闭；再次执行即可恢复。
- `--tools subagent` 或 `settings.json` 的 `defaultTools` 仍可直接激活；宿主没有 `tool_search` 时，可采用显式或手动开启。

## 已知问题（来自本地代码审查，未修改）

- **符号链接路径**：插件用 `fs.realpathSync` 处理 cwd，而 Pi 的 `SessionManager.findById` 不解符号链接。项目路径含软链（macOS 的 `/tmp`、`/var/folders`）时，命名会话可能被判定为“新建”。不用 `session` 参数就不会遇到。
- **测试在 macOS 上是红的**：上游同步来的 `test/` 用例（`index.test.mjs`）在 macOS + Node 26 下 174 通过、12 失败（11 个是 `/var` 与 `/private/var` 的路径断言，1 个假设 20k 层嵌套 `JSON.stringify` 会抛错，Node 26 不会）。整套**没有接入 ffill 的默认 `npm test`**；`test/lazy-activation.test.mjs` 和 `test/model-activation.test.mjs` 分别验证开关契约及 Pi 宿主中的模型自激活。
- **`runner-events.js` / `runner-cli.js` 是未类型化的 JS**（上游 `checkJs: false`），类型检查覆盖不到事件解析和 CLI 参数继承。

## 开发

新增的展示层在 `ui/`，单元测试也随之放在 `ui/*.test.ts`，已被 ffill 的 `npm test` 覆盖（不启动任何 pi 子进程，秒级完成）：

- `ui/live.test.ts` — 运行状态机、编号、状态栏文案
- `ui/panel.test.ts` — 左三右七布局、宽度精确、滚动窗口、键盘交互
- `ui/compact.test.ts` — 没装 ui 时主会话两行的文案
- `ui/status.test.ts` — 段注册 / 回退 setStatus / 重绘请求
- `ui/keys.test.ts` — 面板快捷键的占用判断与回退顺序

上游那套集成测试仍然**无法在 ffill 里直接跑**（子进程靠 `node_modules` 解析宿主包，而 ffill 刻意不装，否则会和宿主各持一份 `pi-tui`）。要验证上游行为，在独立 clone 里跑：

```sh
git clone https://github.com/mjakl/pi-subagent /tmp/mjakl && cd /tmp/mjakl
npm install && npx tsc --noEmit && npm test   # macOS/Node 26 上预期 174 过、12 败
```

单独试载这一个扩展（不写入设置）：

```sh
pi -e /absolute/path/to/ffill/extensions/subagent
```
