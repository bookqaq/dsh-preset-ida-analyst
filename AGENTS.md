# AGENTS.md

面向在本仓库中工作的 AI 编码代理与人类贡献者的说明。

## 仓库简介

本仓库是一个 [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh)（DSH）Agent 预设包：
`@bookqaq/dsh-ida-analyst-preset`，预设 id 为 `ida-analyst`。cordis patch 插入**三条**顶层行：

1. `ida-analyst-loader`（包根行）：持有两个 volatile 设置——`launchCommand`（IDA Assist MCP 桥命令行）
   与 `idaCommand`（`open_in_ida` 用的 IDA 可执行文件，`auto` = 自动发现），以 `idaAnalystLoader`
   服务发布给预设内消费者；浏览器半体把设置区渲染在 Plugins 页本插件详情。
2. `preset-ida-analyst`（`@deepseek-ai/dsh-agent-preset` 声明）：「IDA Pro 逆向分析师」预设。其 plugins
   列表内的 `ida-assist-mcp` wrapper 在**预设作用域**内动态挂载 `@deepseek-ai/dsh-mcp-client`，
   因此 `mcp__ida-assist__*` 工具只进本预设（结构参照本机 `@bookqaq/dsh-playwright-loader`）；
   `ida-scope` 行把工具面收敛到该命名空间加少量文件/任务工具。
3. `ida-task`（`@deepseek-ai/dsh-tool-subagent`）：主会话侧的 `ida_task` 委派工具，`agentPreset`
    固定为 `ida-analyst`（playwright-loader 的 `browser_task` 同款）。配合根行注册的自带 `ida-assist`
    skill 使用：主会话看到 skill + 工具，孩子会话里 `ida-scope` 把 `ida_task` 当外来工具隐藏。

## 目录结构

```
dsh-preset-ida-analyst/
├── package.json          # bundle 清单：patch + dsh.client（浏览器半体注入声明）+ peerDependencies
├── cordis.patch.yml      # 三条 insert：loader 根行 + preset 声明（persona、MCP wrapper、压缩链、scope）+ ida-task 委派工具
├── lib/index.js          # 根行插件：Config（launchCommand/idaCommand，volatile）+ idaAnalystLoader 服务 + 注册自带 skill
├── lib/mcp.mjs           # 预设内 MCP wrapper：动态挂载 dsh-mcp-client，设置变化时序列化重启连接
├── lib/skill-provider.mjs # 自带 ida-assist skill 的 provider（ctx.skills.registerProvider，rank 600）
├── skills/ida-assist/SKILL.md # 主会话侧 skill：说明 ida_task 委派用法
├── lib/client.js         # 浏览器半体：Plugins 页设置区（plugins.bundle.config 槽位 + configForms）
├── lib/launch.mjs        # 启动命令行 tokenizer/parse 纯函数（Host 与表单共用语义）
├── scope.mjs             # 工具面收敛（restrict + guard）+ 自有工具 read_binary / open_in_ida
├── test/scope.test.mjs   # 单元测试：策略/命令解析/IDA 发现/工具，纯逻辑，无运行时依赖
├── test/skill.test.mjs   # 单元测试：skill frontmatter 解析 + 委派版内容断言，纯逻辑
├── test/preflight.mjs    # 装机前自检：patch 结构 + 各行模块解析 + Config schema 校验
└── README.md
```

`node_modules/@deepseek-ai/{schemastery,dsh-mcp-client}` 是指向本机 DSH 安装的符号链接（开发期
peer 解析；已被 .gitignore 忽略），DSH 升级后如解析失败需重建。

## 常用命令

```bash
npm test            # 运行 test/scope.test.mjs 与 test/skill.test.mjs（node --test，无第三方依赖）
npm run preflight   # 装机前自检（默认读 ~/.dsh/profiles/web profile）
```

没有构建步骤；Host 侧运行时是 Node 内置模块 + 两个 peer（`@deepseek-ai/schemastery`、
`@deepseek-ai/dsh-mcp-client`，由 DSH 宿主提供）。浏览器半体 `lib/client.js` 是手写的
`window.__ModuleLoader__.load` 模块，改动后需刷新页面验证。

## 修改约定

- **cordis.patch.yml 是权威来源**：loader、preset 与 ida-task 三条 insert、预设身份、提示词（persona）、子插件列表
  都在这里。每个子行的 `name` 都指向真实存在的 DSH 包（或本包导出），`config` 都通过该包自己的
  Config schema（`preflight.mjs` 会校验）。`ida-scope` 行必须保持在最后（它读取全局工具投影）。
- **Host 自定义代码只允许出现在 `scope.mjs` 与 `lib/`**：`scope.mjs` 不得引入任何 npm 依赖
  （Node 内置除外）；`lib/index.js`/`lib/mcp.mjs` 只允许两个 peer 依赖；`lib/skill-provider.mjs`
  只用 Node 内置（读包内 `skills/ida-assist/SKILL.md`）；修改后必须保持 `npm test` 全绿。
- **可选服务只走 registry 读取，不做属性访问**：预设作用域里 `ctx.<service>` 由 Cordis 沿**祖先链**解析，
  而 profile 级服务（`workingDirectory`、本包根行的 `idaAnalystLoader`）是**兄弟行**提供的，属性读取会抛
  `cannot get property "<service>" without inject`（0.4.0 修过一个这样的 `open_in_ida` 崩溃）。确实需要的
  服务写进 `inject`（会被等待）；只是「有就用、没有就降级」的服务用 `ctx.get(name)` 惰性读取（见
  `scope.mjs` 的 `optionalService` / `sessionWorkingDirectory`）。
- **浏览器半体只有 `lib/client.js`**：槽位键（`plugins.bundle.config` + `BUNDLE_ID`）、`ENTRY_ID`
  （= 根行 id）与 Host 侧文件保持一致；表单字段需与 `lib/index.js` 的 Config 字段一一对应，
  客户端 tokenizer 与 `lib/launch.mjs` 语义保持同步。
- 提示词中的 IDA 工具名（如 `decompile`、`get_xrefs`）随 IDA Assist 插件版本变化，且部分工具按连接
  条件注册（内存/Mesh/Z3）；修改工具相关文案前，先对照官方 Tool Catalog 与实际 server 暴露的工具清单。
- 面向用户的文档写中文 README；代码注释与 patch 注释用英文，风格与现有内容保持一致。
- 不要在本仓库内写入具体二进制/项目名；README 与示例保持通用。

## 验证清单（提交前）

1. `npm test` 通过。
2. `npm run preflight` 通过（需要本机已安装 DSH profile）。
3. 若改了 `cordis.patch.yml` / `lib/*` / `scope.mjs` / persona：新建一个 DSH 会话，确认预设可加载、
   工具目录已收敛（没有 `web_search`/`bash`/`ssh_*` 等外来工具），且**其他预设**看不到 `mcp__ida-assist__*`。
4. 若改了 skill/provider/委派行：新建一个**非本预设**会话，确认 skill 目录有 `ida-assist`、工具目录有
   `ida_task`；在本预设会话里确认 `ida_task` 被隐藏；委派一次端到端跑通。
5. 若改了设置区/命令解析：在 Plugins 页改一次桥命令并保存，确认连接原地重启。

## 发布

- 版本号在 `package.json` 的 `version`；发布前同步更新 README。
- 本包以 `link:` 方式安装进 DSH profile 时，安装后目录不可移动/删除（见 README）；npm 安装则无此限制。
