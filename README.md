# dsh-preset-ida-analyst

一个专注于「用 IDA Pro MCP 分析 IDA 数据库」的 [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) Agent 预设（bundle 形式）。
选中该预设的新会话，身份、工具面、上下文管理都被收敛到「逆向分析师」这一件事上：只读 IDA 数据库，不读工作区，不跑 shell，不上网。

| 项 | 值 |
|---|---|
| 预设 id | `ida-analyst` |
| 显示名 | IDA 逆向分析专家 |
| 花名册顺序 | `order: 10`（排在内置 standard/ptc/minimal/cordis 之后） |
| 依赖的 MCP 服务 | 宿主平面已配置的 `ida-pro` MCP server（工具名形如 `mcp__ida-pro__*`） |

## 目录结构

```
dsh-preset-ida-analyst/
├── package.json          # bundle 清单：dsh.bundle.patch 指向本目录的 patch
├── cordis.patch.yml      # 唯一的 insert 行：preset 声明 + 全部子插件
├── scope.mjs             # 本预设唯一的自定义代码：工具面收敛（restrict + guard）
├── test/scope.test.mjs   # 单元测试：白名单/黑名单/降级/校验，纯逻辑，无运行时依赖
├── test/preflight.mjs    # 装机前自检：patch 结构 + 子行模块解析 + 各包 Config schema 校验
└── README.md
```

## 依赖：IDA Pro MCP 插件的安装与连接

本预设的会话通过 [ida-pro-mcp](https://github.com/mrexodia/ida-pro-mcp) 与 IDA Pro 通信。
在启动会话之前，先完成下面两步。

### 1. IDA 侧：安装 ida-pro-mcp 插件

要求：IDA Pro 8.3+（推荐 9.x，不支持 IDA Free），且 IDA 使用的 Python 为 **Python 3.11+**。

1. **切换 IDA 的 Python 到 3.11**：用 IDA 自带的 `idapyswitch` 指向你的 Python 3.11 解释器，确保
   IDAPython 运行在 3.11 上：

   ```bash
   # 路径以本机 IDA 安装位置为准
   /Applications/IDA\ Professional\ 9.x.app/Contents/MacOS/idapyswitch --force-path "$(which python3.11)"
   ```

   Windows / Linux 下同理（`idapyswitch.exe` / `idapyswitch`，`--force-path` 指向 python3.11 可执行文件）。

2. **安装 ida-pro-mcp 并注册 IDA 插件**：

   ```bash
   python3.11 -m pip install --upgrade ida-pro-mcp
   ida-pro-mcp --install
   ```

   `--install` 会把插件复制/链接进 IDA 的 plugins 目录。**安装后完整重启 IDA**。

3. **验证**：在 IDA 中打开任意数据库后，插件会启动本地 MCP server，默认监听
   `http://127.0.0.1:13337/mcp`。菜单/输出窗口中能看到 `MCP Server` 已启动即可。

### 2. DSH 侧：以 streamable-http 接入 `/mcp` 端点

在 DSH 宿主平面的 MCP 配置（Settings → MCP，或对应的 profile 配置文件）中，添加一个名为
`ida-pro` 的 server，传输方式选 **streamable-http**，URL 指向插件暴露的端点：

| 字段 | 值 |
|---|---|
| server 名 | `ida-pro`（本预设按这个名字消费工具，请保持一致） |
| transport | `streamable-http` |
| URL | `http://127.0.0.1:13337/mcp` |

保存后 DSH 会自动连接；MCP Manager 面板里 `ida-pro` 变为在线（通常可见 30+ 个工具与若干 resource）
即配置成功。

> **兼容性计划**：目前本预设以 `ida-pro-mcp` 为标准实现；后续计划再兼容
> [Hex-Rays 官方的 IDA MCP Server](https://github.com/HexRaysSA/ida-mcp)，届时工具面收敛规则
> （`scope.mjs` 的 `serverName`/前缀白名单）会同步适配。

## 安装 / 升级 / 卸载

### 从 npm 安装（推荐）

包已发布到 npm：[@bookqaq/dsh-ida-analyst-preset](https://www.npmjs.com/package/@bookqaq/dsh-ida-analyst-preset)。

```bash
# 方式一：MCP/插件管理器（GUI 或 agent 工具）
#   plugin_manager  action=install_bundle  target=@bookqaq/dsh-ida-analyst-preset

# 方式二：CLI（按包名安装，自动取 npm 上的最新版本）
dsh plugin --profile web add @bookqaq/dsh-ida-analyst-preset
```

从 npm 安装时，包会以固定版本写入 profile（不再是 `link:`），目录即装即用，没有「不能移动/删除」的限制；
升级同样用上面的命令，或在 profile 里改版本号后让 DSH 重新对账。

### 从本地目录安装（开发模式）

适合改代码调试的场景：

```bash
# 方式一：MCP/插件管理器（GUI 或 agent 工具）
#   plugin_manager  action=install_bundle  target=/绝对路径/dsh-preset-ida-analyst

# 方式二：CLI
dsh plugin --profile web add /绝对路径/dsh-preset-ida-analyst
```

- 本地安装会把本目录以 `link:` 依赖写进 profile（`$DSH_HOME/profiles/<profile>/package.json`），
  **因此本目录不能移动或删除**；要换位置，先 `remove_bundle` 再在新位置安装。
- 改动 `cordis.patch.yml` / `scope.mjs` / `persona` 后，profile 的 HMR 会重新对账（无需重启 harness）；
  但**已经开始的会话保留创建时的插件版本**，验证新内容要新建会话。
- 改完想发布：更新 `package.json` 的 `version`，然后 `npm publish --access public`（scoped 包默认私有，需加该参数）。

### 卸载

```bash
plugin_manager  action=remove_bundle  target=@bookqaq/dsh-ida-analyst-preset
```

## 使用

1. 确认上面的「IDA 侧安装」与「DSH 侧接入」都已完成，且 IDA Pro 里已打开一个数据库
   （MCP Manager 面板可看到 `ida-pro` 在线）。
2. 新建会话，在预设选择器里选 **IDA 逆向分析专家**。
3. 直接提问，例如：「`sub_180XXXXXX` 是干什么的？」「找出解析主文件格式的函数并还原其结构体。」

会话内的工具清单会收敛为：`mcp__ida-pro__*`（IDA 工具）+ `read` / `read_binary` / `write` / `edit` /
`read_image` + `todo_write` + `ask_user_question`。其余宿主级工具（`web_search`、`ssh_*`、`mcp__playwright__*`、`bash` 等）
会**从目录里隐藏**，万一仍然出现（例如某个插件在预设挂载之后才注册工具），调用会被**拒绝执行**并返回一句说明。

其中 `read_binary` 是本预设在 `scope.mjs` 里注册的自有工具：`read` 对二进制文件会在文件系统后端被拒
（`FS_NOT_TEXT`），`read_binary` 走同一后端的原始字节窗口读取，按 16 字节/行的十六进制 + ASCII 形式返回，
配合 `offset` / `length` 分页翻看用户指定的二进制输入（附件、dump、样本）。

## 工具面配置（`scope.mjs` 行）

```yaml
- id: ida-scope
  name: '@bookqaq/dsh-ida-analyst-preset/scope'
  config:
    serverName: ida-pro            # 允许 mcp__ida-pro__*；改这里可换 MCP server 名
    enforce: true                  # 调度期守卫：非白名单调用直接拒绝
    hideForeignTools: true         # 目录期收敛：把外来全局工具从本预设目录中摘掉
    allowedTools: []               # 追加放行的精确工具名，如 [web_search]
    allowedToolPrefixes: []        # 追加放行的前缀，如 ['mcp__playwright__']
```

原理：`ctx.tools.restrict({ deny })` 只能按**精确名**过滤且遇到未知名会抛错，所以黑名单在挂载时由
`ctx.tools.schemas()`（全局视图）动态算出，而不是写死；`ctx.tools.guard()` 是不可逆的调度期判据，
兜住「挂载之后才注册」的工具。两者都注册在本预设的作用域上，只影响本预设的会话，且不碰本预设自己注册的工具。

`enforce: false` 只保留提示词约束（目录仍然收敛）；`hideForeignTools: false` 只保留守卫。

## 设计决策

- `includeRuntimeContext: false` 让沙箱/工作区快照不进入
  上下文——本 agent 的对象是 IDA 数据库。
- **不挂 `dsh-agent-instructions`**：AGENTS.md/CLAUDE.md 属于工作区上下文，与「不读工作区」的约束冲突。需要时再自行加回。
- **不自己连 MCP**：MCP server 由宿主平面配置。`serverName` 在全进程内必须唯一，预设再连一次会和宿主那条
  抢名/重复连接，所以本预设只消费，不自建。
- **装了压缩链**：反编译结果很大，`tool-result-pruner`（8192/4096/1024）+ `compaction-basic` + `/compact` 让长分析不至于爆上下文。
- **不挂 skill / subagent / plan mode**：预设越窄越可控；需要时按 `packages.md` 增行即可。

## 验证

```bash
node --test dsh-preset-ida-analyst/test/scope.test.mjs   # 工具面策略的单元测试
node dsh-preset-ida-analyst/test/preflight.mjs           # 装机前自检（默认读 ~/.dsh/profiles/web）
```

`preflight.mjs` 会依次确认：patch 是单条 insert、preset id 合法、子行列表通过**注册中心自己的**
`entryListProblem` 校验、每个子行模块都能从 profile 解析、每个 `config` 通过对应包自己的 Config schema。

一个只能在 GUI 里做的检查：**新建会话 → 选「IDA 逆向分析专家」→ 问「你现在能调用哪些工具？你是什么模型？」**
期望回答里只有 IDA 工具 + `read/read_binary/write/edit/todo_write/ask_user_question`；
且模型能正确说出自己的模型名（persona 遮蔽生效、基础身份未被清除的标志）。
（本预设的子插件激活失败会被注册中心捕获、只显示在预设选择器的诊断里，所以这一步值得做一次。）

## 已知限制

- 预设花名册与激活诊断在浏览器 Remote 之后，需要 Web GUI 的启动 token；命令行无法单独触发一次「用该预设的会话」。
- `dsh-tool-fs` 的 `read_image` 只在 attachments 挂载时注册；白名单里留着它只是为了容错。
- IDA 工具的**具体名字**随 ida-pro MCP server 版本变化，提示词里的工具表按当前版本的工具写成；
  遇到 unknown tool 时模型被要求先看自己有哪些工具再改调用。
- 尚未兼容 Hex-Rays 官方 [ida-mcp](https://github.com/HexRaysSA/ida-mcp)；支持在其路线图上（见上文「兼容性计划」）。
