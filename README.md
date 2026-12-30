# ffill

补全 Pi 的能力，作为一个 Pi package 管理。

| 扩展 | 用途 |
| --- | --- |
| `extensions/guard` | 对部分高风险工具调用要求确认或直接拦截；连上 pi-web 时，Guard 的确认可从终端或网页任一端完成；非交互模式下，需要确认的操作会被拦截。 |
| [`extensions/web-tools`](extensions/web-tools/README.md) | 搜索公开网页并读取网页内容。 |
| [`extensions/subagent`](extensions/subagent/README.md) | 把自包含任务交给独立上下文的子代理，角色用 Markdown 文件定义；默认不声明委派工具和角色清单；启用 `tool_search` 后模型可按需加载，也可用 `/subagent` 手动切换；状态栏显示运行数，用 `/subagent-list` 打开子代理面板；`Ctrl+P` 空闲时也可用快捷键。 |
| [`extensions/ui`](extensions/ui/README.md) | 优化启动资源、终端状态栏、输入提示符和工具调用的显示。 |

## 兼容性与边界

- 最早在 **Pi 1.8.0 / macOS** 上验证，Guard 也在 **Pi 1.12.0 / macOS** 上验证。更早的 Pi 版本、Linux 和 Windows 尚未验证；UI 和 Guard 都依赖 Pi 的宿主行为。
- **Guard 防误操作，不是安全沙箱。** 只检查 `bash`、`write`、`edit` 及显式标为破坏性的 MCP 工具调用。命令规则是启发式的；文件判定跟随 Pi 的路径规则（1.11 起保留字面 `@` 和 Unicode 空格，`edit` 可匹配已有名称变体），不解析符号链接，也不限制其他程序的文件访问。
- **可选的 pis 手机审批**：被现有规则判为需确认的单条 `git push`，可由配对网页或终端任选一处确认，网页显示完整命令和工作目录。只有接入有效提示的新版 pis 才启用五分钟超时；没有 pis 或使用不支持该协议的旧版，仍由原终端对话处理。组合命令、其他需确认操作和无法完整展示的命令仍只在终端确认，原拦截规则不变。
- **Web Tools** 的搜索只走 Keenable，抓取只支持公开 HTTPS 文本，不登录、不运行 JavaScript。不要同时加载另一个注册 `web_search` 或 `fetch_content` 的扩展。
- **UI** 会接管 footer，并可能替换第三方工具的渲染器。与其他 footer 插件二选一；缺少 Powerline 字体时可用 `PI_UI_PLAIN_FOOTER=1 pi`。
- **Subagent** 是 [`mjakl/pi-subagent`](https://github.com/mjakl/pi-subagent) v4.0.0 的 fork（MIT，commit `ae40ab0`）：调度、进程、会话逻辑未改；展示层做了适配——主会话保留两行摘要，完整卡片移进子代理面板，状态行右端显示 `⠋ 2/3 sub`。随包加载 [默认角色](extensions/subagent/roles/)，同名角色可由 `~/.pi/agent/agents/` 或可信项目的 `.pi/agents/` 覆盖。Subagent 与 UI 可各自单独安装（只通过 `globalThis` 上的两个 Symbol 交换状态行小段），没装 UI 时退回 Pi 原生 `setStatus`。只有 Pi 让出 `Ctrl+P` 时才注册面板快捷键；配置见 [Subagent README](extensions/subagent/README.md#启用-ctrlp)。已知问题：项目路径含符号链接时命名会话可能判定失败；上游集成测试在 macOS 上 12 项为红，详见 [`extensions/subagent/README.md`](extensions/subagent/README.md)。

## 安装

从 GitHub 安装（新增 Subagent 后需要先发 `v0.2.0` tag）：

```sh
pi install git:github.com/feynmannoy/ffill@v0.2.0
```

如果 Pi 已从 `~/.pi/agent/extensions/` 或项目的 `.pi/extensions/` 加载了同样的扩展，请先停用那份，避免重复注册。

### 本地开发

用当前 Pi 版本直接试载一次，不写入设置：

```sh
pi -e /absolute/path/to/ffill
```

确认后，可以让 Pi 持续从这个工作目录加载：

```sh
pi install /absolute/path/to/ffill
```

## 测试

`npm test` 运行 Guard、UI、联网扩展、Subagent 展示层（`extensions/subagent/ui`）以及 Subagent 的按需激活契约（`extensions/subagent/test/lazy-activation.test.mjs`）、Pi 1.9 模型自激活集成测试（`extensions/subagent/test/model-activation.test.mjs`）与清单精简规则（`extensions/subagent/test/contract.test.mjs`）；它不会安装依赖。Subagent 上游的集成测试需要独立 clone 才能跑（见该目录 README），未并入这里。当前使用 Node.js 26 验证。需要支持 `module.registerHooks()` 和 TypeScript 类型擦除的 Node.js，以及已安装的 Pi 宿主依赖。测试默认查找 `~/.pi/agent/install` 下的当前版本；其他安装布局可用 `PI_TEST_HOST_NODE_MODULES` 指定 Pi 的 `node_modules`。Web Tools 的本地 TLS 测试还需要支持 `req -addext` 的 `openssl` 命令。

可选的 pis 集成回归（真实 Pi、隔离 tmux、假模型及替身 Bash / MCP 工具，不执行实际操作）：

```sh
node extensions/guard/pis-integration.mjs ../pi-web/extensions/web-bridge.ts
```

## 许可证

[MIT](LICENSE)
