# ui

Pi 的本地 TUI 扩展：启动资源面板、Powerline footer、`>` 输入提示符、工具调用框和 thinking 样式。Pi 会自动发现本目录的 `index.ts`。

## 启动资源面板

参考 [pi-welcome-screen](https://github.com/kaushikgopal/pi-kaush/tree/main/extensions/pi-welcome-screen) 的无边框布局。头像取自 Neovim 的 `5-alpha.lua`，使用终端默认前景色；放在资源侧边时，头像至少比文字栏低一行。资源按 Context → Prompts → Skills → Extensions 的顺序从左栏往下排，左栏填满后同一区块可接到右栏；窄屏按同样顺序叠放。两栏都排不下时，只允许条目最多的区块使用双列清单（条数相同则优先前面的区块）。双列中的长名称可以换行，不截断。扩展仍按来源分组，同包多个入口只写一次包名，并在包名下逐行列出（`– `）。

头像保留 Alpha 点阵，只裁掉第三行右侧多出的一格，让外缘为 30 列 × 14 行。高度不足时先尝试移到侧边，窗口窄到连 30 列也放不下时才显示文字 `Pi`，不缩放点阵。资源仍放不下时，双列候选区块、Skills 和 Extensions 可按各自栏的剩余空间折叠并显示剩余项数；启动诊断不折叠。沿用 Pi 的全局展开快捷键（默认 `Ctrl+O`）切回原生完整清单、路径和按键帮助。空白全屏欢迎页的提示贴在输入区上方，并为输入区组件和启动诊断预留高度。尊重 Pi 的安静启动和其他 header 插件，不改动启动诊断。通过 Pi 1.8 的原生资源组件读取已加载的列表；无法识别组件时保留原生布局。也可用 `PI_UI_NATIVE_STARTUP=1 pi` 始终使用原生启动界面。

## Powerline footer

主状态行在输入框上方：左侧是当前目录和 `⎇` Git 分支，右侧是模型、推理档位、上下文及缓存。例如 `gpt-6.2-sol (med)  ctx 61.7k/500k (12.3%) · cache in: 24k`。

`ctx` 是已用 token 估算 / 总窗口（`—` 表示暂时未知）。只给百分比上色：已用超过 150k 时标黄，占比超过 80% 时标红；同时满足时红色优先。`cache in` 是当前会话分支最近一次成功模型响应的缓存读取 token，不是会话累计量。

目录用暖沙色，模型名用天蓝色，推理档位保持淡色。Git 分支在干净、有改动和有冲突时分别用成功、警告和错误色。其它扩展通过 `setStatus()` 发布的状态仍显示在输入框下方。

### 其它扩展的尾段

状态行最右可以接别的扩展投递的短段（例如 subagent 的 `⠋ 2/3 sub`），用灰绿色，与 `cache in:` 用同一个 `·` 分隔。两个扩展只通过全局对象上的 Symbol 交流，谁都不 import 对方：

| Symbol | 方向 | 内容 |
| --- | --- | --- |
| `ffill.footer.segments.v1` | 外部写，ui 读 | `Map<id, () => string \| null>`；返回 `null` 就隐藏这一段 |
| `ffill.footer.host.v1` | ui 写，外部读 | `{ requestRender() }`；外部自己跑动画定时器，该调用就触发重绘 |

没有扩展注册段时，这条状态行与以前逐字一致。段太宽时先牺牲 `cache in:`，再让整行裁切。示例见 `../subagent/ui/status.ts`。

Git 只显示非零计数：`+` 暂存、`~` 未暂存、`?` 未跟踪、`!` 冲突、`↑`/`↓` 相对本地上游记录领先/落后的提交数（不会联网 fetch）。`~` 跟随分支名的颜色，`+` 用成功色，`!` 用错误色，`?` 用柔琥珀，`↑` 用银灰，`↓` 用警告色；领先或落后不影响分支名的工作区状态色。未跟踪目录折算为一项。窄窗口先收起 Git 计数和缓存，再隐藏 Git 分支、缩短目录；更窄时收起上下文数字和推理档位，优先保留模型和上下文百分比。

默认使用 Powerline 分隔符和 Git 分支图标；字体不支持时，用 `PI_UI_PLAIN_FOOTER=1 pi` 启动，分别换成 `|` 和 `git:`。本扩展已接管 Pi 的 footer，无需同时启用 `pi-powerline-footer`。

## 输入框

输入框上下两条边框和行首的 `>` 都是蓝色（dark `#7AA8E0` / light `#3468A8`），正文不着色；Pi 内嵌在顶边里的 working 状态文本仍用它自己的颜色。实现只替换了 `borderColor` 并把它定义成只读访问器——Pi 在推理档位或模型变化时会执行 `editor.borderColor = theme.getThinkingBorderColor(level)`，普通赋值会被这层访问器忽略，所以输入框始终是同一支蓝色（bash 模式也不再变色）。圆角、padding、光标、补全、鼠标列宽全走原生逻辑。

首个可见编辑行以 `>` 开头，换行与正文对齐。提示符只影响显示，不会进入草稿或发送内容；原生快捷键、补全和编辑行为不变。如果已有扩展接管输入框，`ui` 不覆盖它。

## Step frames

把每次工具调用画成一个圆角框。**纯渲染层**：不注册工具、不发消息、不改 system prompt，
模型看到的内容和原生完全一致。

```
 ╭─ ✓ bash npm test ────────────────────────────── 412ms ─╮
 │ PASS src/app.test.ts  (+2)                             │
 ╰────────────────────────────────────────────────────────╯
```

`read` / `fetch_content` / `web_search`（及 Web 工具别名）、`write` / `edit`、`bash` / `codemode` 都用固定蓝灰框。只有工具名按组着色，依次为浅灰蓝、暖沙、银灰；参数和正文不随状态重上色。运行中转圈，完成显示 `✓`，失败显示 `×`，状态符号始终同色。其他工具保留原有配色。

`bash` 工具名后显示意图注释或命令摘要；`read` / `edit` 这类工具只取路径最后一段。读取 `SKILL.md` 时仍显示技能名，不再换成紫框。

## 操作

- **单击任意一行**：只折叠/展开这一步（需要 fullscreen TUI 模式才有鼠标）
- **`Ctrl+O`**：pi 自带的全局展开/折叠
- 思维链：只有框头和左侧竖线，折叠沿用 pi 原生（单击 thinking 或 `Ctrl+T`）
- 想让思维链保持原样：启动 pi 前设 `STEP_FRAMES_NO_THINKING=1`

## 标题：有意图用意图，没意图只留程序名 + 短参数

`bash` 工具名后优先显示 `# Intent: …` 注释；没写就退到命令摘要 —— **程序名必留，参数只留又短又不带路径的**。
绝对路径、文件名、正则比程序名长好几倍，塞进标题只会把能读的几个字挤没；而且边框层从尾部截断，
最先被切掉的恰好是文件名。

```
 ╭─ ✓ bash cd · python3 - ⟨heredoc⟩ ────────────────────────── 138ms ─╮
 │ Verify those pages with DOM assertions, computed styles …  (+3)     │
 ╰─────────────────────────────────────────────────────────────────────╯
```

- 按 `&& || | ;` 换行分段（**引号内的 `|` 不切**）
- 每段 = 程序名 + 最多两个短参数；**短** = ≤ 12 字符且不含 `/` `\` `~` `$`，也不是 `KEY=VALUE` / 重定向
- 碰到第一个长参数就停（不跳过拼贴），每段再压到 24 字符：`cd /workspace/example && npm test` → `cd · npm test`
- `FOO=1 npm …` 这种 env 前缀剥掉；纯注释段（`# 说明`）不算命令
- 最多三段，多出来的记 `+N`；heredoc 标 `⟨heredoc⟩`，正文不塞进标题
- 首行是 `# Intent: …` 注释时，用注释正文当标题（前缀在框头里不显示；旧的 `# 意图：…` 也兼容）

| 命令 | 命令摘要（跟在 `bash` 后） |
|---|---|
| `sleep 10` | `sleep 10` |
| `head -3 docs/x.md` | `head -3` |
| `python3 docs/build.py --fast` | `python3` |
| `ls -la ~/example` | `ls -la` |
| `grep -rn "retry" /workspace/example/src` | `grep -rn "retry"` |

**非 bash 工具**（`read` / `edit` / `ls` / `grep` / MCP …）标题 = 工具名 + 路径最后一段：
`read ~/example/AGENTS.md` → `read AGENTS.md`，`edit src/renderer/PracticePanel.tsx` → `edit PracticePanel.tsx`。
目录再长也不进标题；没有 `path` 参数的工具（比如 `grep -rn TODO`）只显示工具名。

展开后**先显示完整命令**，分隔线下面才是输出：

```
 ╭─ ✓ bash cd · python3 - ⟨heredoc⟩ ────────────────────────── 138ms ─╮
 │ ❯ cd /workspace/example && python3 - <<'PY'                       │
 │   p='docs/pitfalls.md'                                              │
 │   s=open(p).read()                                                  │
 │   PY                                                                │
 ├─────────────────────────────────────────────────────────────────────┤
 │ Verify those pages with DOM assertions …                            │
 ╰─────────────────────────────────────────────────────────────────────╯
```

命令超过 12 行会折叠成 `… (+N lines)`；运行中且已展开时也会先显示完整命令。

### 意图注释（优先于命令标题）

命令首行写一行注释，框的标题就直接用它 —— 命令自带说明，复制出去也自解释，且不额外占上下文：

```bash
# Intent: 修正 pitfalls 里 "not retry" 的错误表述
cd /workspace/example && python3 - <<'PY'
...
PY
```

```
 ╭─ ✓ bash 修正 pitfalls 里 "not retry" 的错误表述 ──────────── 138ms ─╮
 │ Verify those pages with DOM assertions …  (+3)                       │
 ╰──────────────────────────────────────────────────────────────────────╯
```

识别规则：首个非空行、以 `#` 开头、且命令不止一行。`# Intent: …`、旧的 `# 意图：…` 和普通 `# 说明` 都认。
标题会去掉 `Intent:` 或 `意图：` 前缀；展开后仍显示原始命令。
取不到注释时退回下面的命令摘要。

让模型自觉写这条注释，在你自己的 `AGENTS.md` 里加一句即可（不占扩展的地）：

```md
** bash 意图注释规则 ** ：调用 bash 工具时，如果命令跨行或含有多个 `&&` / `|` / `;`，
命令首行必须先写一行注释 `# Intent: <一句话说明这条命令要做什么>`，完整命令紧跟其后。
```

## 和别的 UI 扩展共存：框头会标 `⚠`

step-frames 会给**每个**工具调用套框，包括别的扩展注册的工具（todo、MCP bridge…）。`subagent` 也套框，只是边框用灰绿色，并把结果摘要折成一行。
如果那个工具自己带 `renderCall` / `renderResult`（作者已经配好了自己的卡片），我们的框会把它顶掉——
所以这种情况框头会多一个 `⚠`：

```
 ╭─ ✔ ⚠ some-extension-tool ─────────────────── 138ms ─╮
 │ done                                                 │
 ╰──────────────────────────────────────────────────────╯
```

`subagent` 是内置适配，不标 `⚠`，且框头会显示角色名与打开面板的键：

```
 ╭─ ✔ subagent explore, reviewer · Alt+S ─────── 0.4s ─╮
 │ 2/2 succeeded                                        │
 ╰──────────────────────────────────────────────────────╯
```

展开后会多一行人话：

```
 │ ⚠ 这个工具自带渲染器（可能是别的扩展），已被 step-frames 覆盖 │
```

判断依据：`next()` 里有没有 `renderCall` / `renderResult`。

- pi 自己的 7 个内置工具（`bash` `read` `write` `edit` `grep` `find` `ls`）**不标**——它们自带的渲染器就是 pi 的默认渲染器，抢过来是本分
- 没有自定义渲染器的 MCP / 自定义工具**不标**——它们本来就没有卡片可抢

看到 `⚠` 就说明：这里原有的样子你看不到了。两个办法，写在扩展同目录的 [`step-frames.json`](./step-frames.json) 里：

```json
{
  "quiet": ["some-extension-tool"],
  "skip": []
}
```

| 键 | 效果 | 什么时候用 |
|---|---|---|
| `quiet` | 照套框，只是不标 `⚠` | 我就想要框，但别每次都提醒我 |
| `skip` | 连框都不套，交回它自己的渲染器 | 那个工具自带卡片/按钮，框会把它废掉 |

名字支持结尾 `*` 通配（`mcp__*`）。配置文件不存在或写坏了就只用内置规则，
不会因此把 TUI 带崩；改了配置需要 `/reload`（只在扩展加载时读一次，不在渲染热路径里读文件）。

以下适配已内置，不需要在 `step-frames.json` 里配置：

| 工具 | 自带渲染器来自 | 默认处理 | 为什么 |
|---|---|---|---|
| `bash` `read` `write` `edit` `grep` `find` `ls` `powershell` | pi 内置 | 套框（不标 ⚠） | 它们的就是默认渲染，抢是本分 |
| `web_search` `fetch_content` 及原有 Web 工具别名 | `extensions/web-tools` / pi-web-access | **套框，不标 ⚠** | 可以用 `skip` 恢复原渲染 |
| `codemode` | Pi 的原生渲染器 | **套框，保留原生内容** | 保留 JavaScript 高亮、子调用状态与费用、计时、文本及图片输出 |
| `subagent` | `extensions/subagent` | **灰绿框，不标 ⚠** | 边框为 `#7AAA96`，框头带角色名与面板键 |
| `tool_search` `subagent_launch` `subagents_enable` `contact_supervisor` | 无 | 套框 | 没有自带渲染器，框不会顶掉任何东西 |

想看某个工具原本的样子：只需把它加入 `skip`，该规则优先于内置适配。

`codemode` 仍由 Pi 启用（例如 `pi --tools +codemode`）。长脚本默认预览前 6 个屏幕行；点击脚本末尾提示单独展开/折叠脚本，点击框头或结果切换结果，`Ctrl+O` 全局展开/折叠。`tools.bash()` 的子调用在折叠时显示 Bash 意图或短命令摘要，展开后显示 Pi 的原始参数预览。`# Intention:` 也是 `# Intent:` 的别名。若 Pi 已截断子调用参数，保留原预览；若 Pi 没提供完整的原生渲染器，不接管这一行。

## 实现要点

- 只用 `pi.registerToolRenderer()`（公开 API）把渲染换成自己的组件，`renderShell: "self"` 接管外框，
  因此不走 pi 的底色和 padding。
- pi 的工具行是 **call / result 两个渲染槽**，所以一步由两个组件拼成：
  `head` 画顶边（运行中或折叠时自己把框合上），`tail` 画展开态正文和底边；两者共享同一份行内状态。
- 「有没有 tail」不能靠 `status === "running"` 推断：bash 一开始推增量结果，状态还是 running，
  但 tail 已经建出来了。头尾都画就会**把命令画两遍**（上框一遍、下框一遍）。
  所以结果槽第一次渲染时打 `tailReady` 标记，head 看到它就不再自己合框。
- 结果槽里拿不到 `isError`，完成状态取自渲染上下文的 `ctx.isError`，增量结果仍视为运行中。常用工具共用一个转圈计时器，全部完成或会话退出时停止。
- 宽度一律走 `visibleWidth` / `truncateToWidth`，正文里的 ANSI 颜色和 CJK 宽字符都不会撑破边框。
- 上色走自己的 `paint()` 而不是直接 `theme.fg()`：pi 的主题 token 会改名，而 `fg()` 遇到不认识的 token
  是 `throw`，我们的 `render()` 又不在 pi 的错误兜底里。降级成无色、同一主题下每个 token 只试一次。
- 正文的 `\r` / `\t` 会被清掉，避免进度条输出把整屏画坏。
- 冲突检测只看 `next()`（下游：其它扩展的 resolver + 工具定义）。如果两个插件都把自己排在最前面，
  谁后注册谁的外层先被剥掉，这里照样会标 `⚠`。

## 文件

| 文件 | 作用 |
|---|---|
| `index.ts` | 注册工具框、thinking 样式、footer 和输入框 |
| `editor.ts` | 在原生编辑区预留的空白中绘制 `>` |
| `footer.ts` | 输入框上方的 Powerline 布局、外部尾段注册表，以及底部的扩展状态 |
| `startup-resources.ts` | 自适应启动布局，兼容 Pi 1.8 原生资源面板 |
| `git-status.ts` | 异步读取 Git 分支和状态计数 |
| `step-frames.ts` | `registerToolRenderer` + thinking 的 markdown transformer |
| `frame.ts` | 纯绘制：圆角框、状态配色（读取 `SKILL.md` 用紫框）、宽度安全、点击折叠 |
| `summarize.ts` | 工具调用 → 标题 / 完整命令 / 折叠摘要 / 展开正文（纯函数） |
| `policy.ts` | 配置（`step-frames.json`）+ 决定：套不套框、标不标 `⚠` |
| `*.test.ts` | 单测 + 对 pi 真实 `ToolExecutionComponent` 的集成测试 |

## 测试

```bash
node --import ./test-hooks.mjs --test
```

`test-hooks.mjs` 只是让 node 在 pi 之外能解析 `@earendil-works/*`；pi 运行时不需要它。

## 已知边界

- 不属于本扩展：模型回复正文仍是原生渲染，不做框。
- `regular`（非 fullscreen）TUI 模式没有鼠标，只能用 `Ctrl+O` 全局展开。
- 只改显示：折叠不会影响会话记录、导出或模型上下文。
