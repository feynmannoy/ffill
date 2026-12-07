# ffill

补全 Pi 的三项能力，作为一个 Pi package 管理。

| 扩展 | 用途 |
| --- | --- |
| `extensions/guard` | 对部分高风险工具调用要求确认或直接拦截；非交互模式下，需要确认的操作会被拦截。 |
| [`extensions/web-tools`](extensions/web-tools/README.md) | 搜索公开网页并读取网页内容。 |
| [`extensions/ui`](extensions/ui/README.md) | 优化启动资源、终端状态栏、输入提示符和工具调用的显示。 |

## 兼容性与边界

- 目前在 **Pi 1.8.0 / macOS** 上验证。更早的 Pi 版本、Linux 和 Windows 尚未验证；UI 和 Guard 都依赖 Pi 的宿主行为。
- **Guard 防误操作，不是安全沙箱。** 只检查 `bash`、`write`、`edit` 及显式标为破坏性的 MCP 工具调用。命令规则是启发式的；文件判定按 Pi 1.8.0 的内置写入路径规则做词法规范化，不跟踪符号链接，也不限制其他程序的文件访问。
- **Web Tools** 的搜索只走 Keenable，抓取只支持公开 HTTPS 文本，不登录、不运行 JavaScript。不要同时加载另一个注册 `web_search` 或 `fetch_content` 的扩展。
- **UI** 会接管 footer，并可能替换第三方工具的渲染器。与其他 footer 插件二选一；缺少 Powerline 字体时可用 `PI_UI_PLAIN_FOOTER=1 pi`。
- **Subagent** 不内置。可以另装 `pi-subagents`；本包会保留 `subagent` 的原渲染器，子任务是否加载 Guard 和联网工具取决于其配置，尚未验证。

## 安装

从 GitHub 安装 `v0.1.0`：

```sh
pi install git:github.com/feynmannoy/ffill@v0.1.0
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

`npm test` 运行 Guard、UI 和联网扩展测试；它不会安装依赖。当前使用 Node.js 26 验证。需要支持 `module.registerHooks()` 和 TypeScript 类型擦除的 Node.js，以及已安装的 Pi 宿主依赖。测试默认查找 `~/.pi/agent/install` 下的当前版本；其他安装布局可用 `PI_TEST_HOST_NODE_MODULES` 指定 Pi 的 `node_modules`。Web Tools 的本地 TLS 测试还需要支持 `req -addext` 的 `openssl` 命令。

## 许可证

[MIT](LICENSE)
