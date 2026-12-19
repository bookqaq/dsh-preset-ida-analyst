# dsh-preset-ida-analyst

一个专注于「用 Hex-Rays IDA Assist MCP 分析 IDA 数据库」的 [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) Agent 预设（bundle 形式）。
选中该预设的新会话，身份、工具面、上下文管理都被收敛到「逆向分析师」这一件事上：只读 IDA 数据库，不读工作区，不跑 shell，不上网。

预设**自带 MCP 连接**：`ida-assist` stdio 桥挂在预设自己的作用域里，`mcp__ida-assist__*` 工具只在本预设的会话出现，其他预设不可见，也无需任何手工 MCP 配置；桥的启动命令与 IDA 可执行文件在 **Plugins 页本插件的设置区**配置，保存即原地重连。

主会话（其他预设）不直接看到 IDA 工具：插件自带 `ida-assist` **skill**（教主代理这是什么、何时用）与 `ida_task` **委派工具**（把一次分析派给 `ida-analyst` 预设的子代理），即 playwright-loader 的「按需加载」模式——IDA 工具面只在真正干活的孩子会话里展开，主会话的工具目录保持小巧。

| 项 | 值 |
|---|---|
| 预设 id | `ida-analyst` |
| 显示名 | IDA 逆向分析专家 |
| 花名册顺序 | `order: 10`（排在内置 standard/ptc/minimal/cordis 之后） |
| MCP 服务 | 预设内自建 `ida-assist` 连接（IDA Assist 的 stdio 桥，工具名形如 `mcp__ida-assist__*`，仅本预设可见） |
| 主会话入口 | 自带 `ida-assist` skill + `ida_task` 委派工具（固定派发给本预设） |
| 设置入口 | Plugins 页 → 本插件详情 → 设置（桥启动命令 / IDA 可执行文件） |

## 目录结构

```
dsh-preset-ida-analyst/
├── package.json          # bundle 清单：patch 指向 cordis.patch.yml；dsh.client 声明浏览器半体
├── cordis.patch.yml      # 三条 insert：loader 根行（设置+服务+skill）+ preset 声明（含 MCP wrapper 子行）+ ida_task 委派工具
├── lib/index.js          # 根行：launchCommand/idaCommand 设置（volatile）+ idaAnalystLoader 服务 + 注册自带 skill
├── lib/mcp.mjs           # 预设内 MCP wrapper：动态挂载 dsh-mcp-client，设置变化原地重启连接
├── lib/skill-provider.mjs # 自带 ida-assist skill 的 provider（ctx.skills.registerProvider，rank 600）
├── skills/ida-assist/SKILL.md # 主会话侧 skill：说明 ida_task 委派用法
├── lib/client.js         # 浏览器半体：Plugins 页设置区（两个命令字段 + zh/en 文案）
├── lib/launch.mjs        # 启动命令行 tokenizer/parse（纯函数，可单测）
├── scope.mjs             # 工具面收敛（restrict + guard）+ 自有工具 read_binary / open_in_ida
├── test/scope.test.mjs   # 单元测试：策略/白名单/命令解析/IDA 发现/工具，纯逻辑，无运行时依赖
├── test/skill.test.mjs   # 单元测试：skill frontmatter 解析 + 委派版内容断言，纯逻辑
├── test/preflight.mjs    # 装机前自检：patch 结构 + 各行模块解析 + Config schema 校验
└── README.md
```

## 依赖：IDA 侧安装 Assist

要求：**IDA Pro 9.4 / 9.5**（本方案在 9.5 上验证）。Assist 是原生插件，不需要 `idapyswitch`/Python 3.11 那套准备。

1. 从 My Hex-Rays 门户（或 IDA 插件仓库）获取 Assist 归档，把 `plugins/assist/` 解压到 IDA 用户目录：
   - macOS / Linux：`~/.idapro/plugins/assist`
   - Windows：`%APPDATA%\Hex-Rays\IDA Pro\plugins\assist`
2. 重启 IDA 并打开一个数据库；Assist 面板默认打开（`Ctrl+Shift+K` 或 View → Assist）。
3. 排障用插件自带 CLI：

   ```bash
   ~/.idapro/plugins/assist/bin/assist --diagnose
   # conclusion 一行应为 "assist-mcp network endpoint ... [running]"
   # 若提示 "Mesh MCP has no initialized endpoint; open Assist in IDA first"，先开 IDA
   ```

**DSH 侧无需手工配置 MCP**：安装本 bundle 后，预设会自己拉起桥进程（默认命令 `<home>/.idapro/plugins/assist/bin/assist --mcp`，Windows 在设置区改成绝对路径）。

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
- 仓库里的 `node_modules/@deepseek-ai/*` 是指向 DSH 安装目录的符号链接（供本地解析 peer 依赖，
  `schemastery` 与 `dsh-mcp-client`），随 DSH 升级可能需要重建。
- 改动 `cordis.patch.yml` / `lib/*` / `scope.mjs` / persona 后，profile 的 HMR 会重新对账（无需重启 harness）；
  **浏览器半体（`lib/client.js`）改动需要刷新页面**，若设置区未出现则重启 harness 一次。
  但**已经开始的会话保留创建时的插件版本**，验证新内容要新建会话。
- 改完想发布：更新 `package.json` 的 `version`，然后 `npm publish --access public`（scoped 包默认私有，需加该参数）。

### 卸载

```bash
plugin_manager  action=remove_bundle  target=@bookqaq/dsh-ida-analyst-preset
```

## 设置界面（Plugins 页）

Plugins → 本插件详情页，设置区（默认折叠）有两个字段，**保存即生效**（volatile 写入，桥连接原地重启，无需重启会话）：

| 字段 | 默认 | 说明 |
|---|---|---|
| 桥启动命令 | `<home>/.idapro/plugins/assist/bin/assist --mcp` | 启动 IDA Assist MCP 桥的完整命令行（可执行文件 + 参数，空格分隔，含空格的参数加引号；支持 `~` 前缀）。远程/VM 场景可加 `--connect host:port`（还需 `ASSIST_MCP_CONNECTION_CODE` 环境变量） |
| IDA 可执行文件 | `auto` | `open_in_ida` 拉起 IDA 用的二进制绝对路径；`auto` = 自动发现：`/Applications` 与 `~/Applications` 下最新版 `IDA (Professional) x.y.app`（Free/Demo 除外），Linux 常见安装位；Windows 必须显式填写 |

连接行为：

- **首次连接批准**：IDA 的 Assist 会在设置里要求批准该 MCP 客户端（Assist settings → MCP clients），批准后工具才可用。
- **权限组**：每个工具调用还受 IDA 端权限门控（Settings → Permissions → Assist，On / Ask / Off）。会话中模型遇到权限/批准类错误属预期行为，它会提示你去 IDA 里处理。
- **IDA 未开时**：桥进程自愈等待（Assist 设计为「IDA 起来后自动接上」）；若长时间未开导致重连预算（默认 100 次、≤10s 间隔）耗尽，在设置区重新保存一次即重连。
- **作用域**：`mcp__ida-assist__*` 只注册进本预设。若你以前手工建过名为 `ida-assist` 的宿主级 MCP 连接，请禁用/删除，否则本预设会话会看到两份工具（互不冲突但重复）。
- **官方连接器插件（DSH ≥ 0.3.0，Plugins 页 Experimental → Connectors）**：该页签管理的是宿主平面的 MCP 连接（`@deepseek-ai/dsh-mcp-manager/server` 行与官方连接器），**不感知、也不会接管**本插件挂在预设作用域里的 `ida-assist` 桥——这是官方文档明确的行为（预设自持连接不在 manager 治理范围）。两者可以共存；唯一要注意的是**不要**在 Connectors 的「自定义 MCP 服务器」里新建名为 `ida-assist` 的条目：那会在宿主平面再注册一套同名 `mcp__ida-assist__*` 工具，与本预设的连接重名（0.3.0 起 dsh-mcp-client 按作用域校验 `serverName`，重名会在宿主平面与预设平面各挂一份，工具列表出现两份）。

## 使用

1. 确认 IDA Pro 在运行且已打开数据库（或直接走下面的命令驱动流程）。
2. 新建会话，在预设选择器里选 **IDA 逆向分析专家**。
3. 直接提问，例如：「`sub_180XXXXXX` 是干什么的？」「找出解析主文件格式的函数并还原其结构体。」

### 命令驱动的完整流程：给路径 → 自己开 → 连续分析 → 有记录

参考 [REA](https://github.com/morluto/rea)（Reverse Engineer Anything）验证过的「open → staged workflow → finding ledger」工作形式，用 IDA Assist 原语实现。预设提示词只描述工具能力、不规定流程，下面是推荐用法：

1. **开**：把目标文件路径（二进制或 `.i64`/`.idb`）丢给会话，模型调用 `open_in_ida`（本预设有工具）拉起本机 IDA 打开它；Assist Mesh 自动收录新实例，模型轮询 `list_databases` 直到新库出现（新文件首开可能有加载对话框，需在 GUI 点一次），再 `use_database` 固定。
2. **连续**：模型用 `todo_write` 维护「问题 → 所需证据 → 状态」清单逐题推进；长分析由压缩链（`tool-result-pruner` + `compaction-basic` + `/compact`）兜住；跨会话恢复 = `open_in_ida` 重开同一库 + `recall` 读回知识 + 读台账。
3. **有记录**（推荐做法：每个已证实结论落三处）：
   - `remember` 写入 Assist 按二进制持久化的知识库（下次 `recall` 可读回）；
   - `rename` / `set_function_prototype` / `add_comment` 写入 IDB，随库保存；
   - 工作区台账 `analysis-<binary>.md`（可选，`write`/`edit` 维护）：目标、逐条结论+证据+置信度、未决问题、会话日志。

与 REA 的差异：REA 不启动 IDA GUI（attached 绑已开库 / headless 开私有副本且不保存），记录靠 Evidence 台账；ida-assist 无 headless（Qt 面板插件），故本预设改由 `open_in_ida` 拉起 GUI + Mesh 收录，记录改用 Assist 知识库 + IDB 标注 + 工作区台账——持久性更强（直接落在用户数据库与知识库里）。

### 主会话委派：`ida-assist` skill + `ida_task`

不选本预设的普通会话不会看到任何 IDA 工具；插件给主会话准备了两个入口（playwright-loader 同款模式）：

- **自带 skill `ida-assist`**（`skills/ida-assist/SKILL.md`，由 `lib/skill-provider.mjs` 注册进 `ctx.skills`）：
  出现在主会话的 skill 目录里，正文只教一件事——IDA 工具不在你的目录里，用 `ida_task` 把一次自包含的
  分析任务派给 `ida-analyst` 预设的子代理：写明文件路径、目标、步骤、要回报的事实（地址/命名/字符串原样）、
  约束（默认只读、改动要回报撤销路径、不要关 IDA）。IDA 在两次委派之间保持打开，后续委派很便宜；
  子代理自己会用 `ask_user_question` 处理 Assist 首次批准之类的用户决策。
- **委派工具 `ida_task`**（顶层 `ida-task` 行，`@deepseek-ai/dsh-tool-subagent`，`agentPreset: ida-analyst`
  固定）：`provider: spawn` 起一个本预设子代理并只返回其最终报告。该行挂在顶层（主会话侧）；预设里的
  `ida-scope` 会把它当外来工具再次隐藏，分析师孩子不可能再生分析师。

注意：若 `~/.agents/skills/ida-assist/` 还留着旧的用户级 skill（脚本流水线版），它按优先级（用户级 400/500
高于 bundled 600）**遮蔽**本插件的自带版本；删除或改名那份拷贝后，自带 skill 才会生效。

### 会话工具面

`mcp__ida-assist__*`（IDA Assist 工具，默认**整命名空间放行**，含 `python`/`execute_command` 等宿主面工具——安全边界是 IDA 端权限卡）+ `open_in_ida` + `read` / `read_binary` / `write` / `edit` / `read_image` + `todo_write` + `ask_user_question`。其余宿主级工具（`web_search`、`ssh_*`、`mcp__playwright__*`、`bash` 等）会**从目录里隐藏**，万一仍然出现（例如某个插件在预设挂载之后才注册工具），调用会被**拒绝执行**并返回一句说明。

其中 `read_binary` 是 `scope.mjs` 注册的自有工具（`read` 对二进制文件会被文件系统后端拒绝 `FS_NOT_TEXT`；按 16 字节/行十六进制 + ASCII 返回，配合 `offset`/`length` 翻页）；`open_in_ida` 同为自有工具（只以用户点名的文件为参数拉起配置好的 IDA，不经 shell、不收任意参数）。

## 工具面配置（`ida-scope` 行）

```yaml
- id: ida-scope
  name: '@bookqaq/dsh-ida-analyst-preset/scope'
  config:
    serverName: ida-assist           # 允许 mcp__ida-assist__*；与 wrapper 行保持一致
    idaCommand: auto                 # open_in_ida 的后备 IDA 路径（有根行设置时以设置为准）
    enforce: true                    # 调度期守卫：非白名单调用直接拒绝
    hideForeignTools: true           # 目录期收敛：把外来全局工具从本预设目录中摘掉
    allowedTools: []                 # 追加放行的精确工具名（优先级最高）
    allowedToolPrefixes: []          # 追加放行的前缀，如 ['mcp__ida-pro__']（遗留 ida-pro-mcp）
    deniedTools: []                  # 命名空间内拒绝的裸名清单；默认空 = 整命名空间放行
```

判定优先级：`allowedTools` 精确名 > `deniedTools`（对允许前缀下的裸名生效） > 前缀放行 > 拒绝。

默认 `deniedTools` 为空：宿主面工具交给 IDA Assist 的权限卡按调用门控。若希望预设自己在注册表层也拒绝它们：

```yaml
    deniedTools: [python, execute_command, read_file, list_dir, find_files,
                  search_files, write_file, edit_file, create_directory,
                  move_path, delete_path, mesh_script_fanout]
```

原理：`ctx.tools.restrict({ deny })` 只能按**精确名**过滤且遇到未知名会抛错，黑名单在挂载时由
`ctx.tools.schemas()`（全局视图）动态算出；`ctx.tools.guard()` 是不可逆的调度期判据，兜住「挂载之后才注册」的工具。
两者都注册在本预设作用域上，只影响本预设会话，且不碰本预设自己注册的工具。

MCP 连接行为（超时/重连）在 wrapper 行（`ida-assist-mcp`）配置：`toolCallTimeoutMs`（默认 120000）、
`reconnect.initialDelayMs/maxDelayMs/maxAttempts`（默认 1000/10000/100）、`failOnStartupError`（默认 false）。

## 设计决策

- **自持 MCP 连接（playwright-loader 模式）**：连接由预设内的 wrapper 挂载 `@deepseek-ai/dsh-mcp-client` 建立，工具只进本预设作用域；命令是根行的 volatile 设置，Plugins 页保存 → wrapper dispose 旧连接、以新命令原地重启，工具名全程稳定。不自建第二条宿主级连接，也不与宿主平面抢名。
- `includeRuntimeContext: false` 让沙箱/工作区快照不进入上下文——本 agent 的对象是 IDA 数据库。
- **不挂 `dsh-agent-instructions`**：AGENTS.md/CLAUDE.md 属于工作区上下文，与「不读工作区」的约束冲突。需要时再自行加回。
- **宿主面工具默认放行**：预设默认整命名空间放行，把这道安全边界交给 IDA Assist 的权限卡；需要注册表层硬拒绝时用 `deniedTools` 收紧。persona 把工作区文件限定在用户点名的输入与报告导出，并列出预设自有的 `read`/`read_binary`/`write`/`edit`。
- **`open_in_ida` 只做最小动作**：解析+stat 用户点名文件、spawn 配置好的 IDA（argv 直传、detached、无 shell），不做等待/轮询——等待由模型用 `list_databases` 完成，符合「工具薄、决策在模型」的分层。spawn 的 `error` 事件（`ENOENT`/`EACCES`）会被等待并报成工具错误，不再出现「显示 launched 但其实没起来」。
- **预设作用域里的可选服务走 registry 读取**：预设行看到的 `workingDirectory`、`idaAnalystLoader` 是 profile 级的**兄弟行**提供的，而 Cordis 的属性访问只沿祖先链解析，`ctx.workingDirectory` 会直接抛 `cannot get property "workingDirectory" without inject`。所以「有就用、没有就降级」的服务一律用 `ctx.get(name)` 惰性读取（`optionalService`），必需服务才写进 `inject`。
- **装了压缩链**：反编译结果很大，`tool-result-pruner`（8192/4096/1024）+ `compaction-basic` + `/compact` 让长分析不至于爆上下文；IDA Assist 自带 `expand_tool_result` 可翻看被裁剪的大结果。
- **预设内部不挂 skill / plan mode，委派放在预设外面**：预设本身的工具面越窄越可控；但「按需加载」走
  playwright-loader 模式——顶层 `ida-task` 行给主会话一把固定 preset 的 `ida_task`，根行注册的 `ida-assist`
  skill 告诉主会话何时/如何用它，IDA 的几十个工具只在子代理会话里展开。`ida-scope` 把 `ida_task` 对预设
  内部隐藏，委派链到孩子为止。

## 验证

```bash
node --test dsh-preset-ida-analyst/test/scope.test.mjs dsh-preset-ida-analyst/test/skill.test.mjs   # 策略/命令解析/skill 的单元测试
node dsh-preset-ida-analyst/test/preflight.mjs           # 装机前自检（默认读 ~/.dsh/profiles/web）
```

`preflight.mjs` 会依次确认：patch 是单条 insert 含 loader + preset + ida-task 三行、preset id 合法、子行列表通过**注册中心自己的** `entryListProblem` 校验、所有顶层行与 wrapper/scope 各行模块能从 profile 解析、`config` 通过对应包自己的 Config schema。

GUI 检查（建议做一次）：

1. Plugins 页本插件详情出现设置区，改桥命令保存后连接重启（改成坏路径 → 连接报错；改回 → 恢复）。
2. 新建会话选预设，问「你能调用哪些工具」——期望只有 IDA Assist 工具 + `open_in_ida` + `read/read_binary/write/edit/todo_write/ask_user_question`，并能说出自己的模型名。
3. 另开一个 standard 预设会话确认**看不到** `mcp__ida-assist__*`。
4. 同一个 standard 会话确认 skill 目录里有 `ida-assist`（正文是委派版）且工具目录里有 `ida_task`；在预设会话里确认**看不到** `ida_task`（`ida-scope` 隐藏了它）。
5. 端到端：standard 会话给一个样本路径 → `ida_task` 委派 → 子代理 `open_in_ida` → IDA 打开 → `list_databases` 出现新库 → `use_database` → 提问 → 子代理回报结论；再在预设会话里直接检查 `remember`（重开会话 `recall` 读回）、IDB 标注、`analysis-<name>.md` 台账。

## 已知限制

- 桥要求 IDA 正在运行且至少打开一个数据库；IDA 未开时无 `mcp__ida-assist__*` 工具（persona 有指引文案），重连预算耗尽后保存一次设置即重连。
- IDA Assist 的**具体工具名**随插件版本变化，且部分工具按连接条件注册（内存、Mesh、Z3）；persona 的工具表按
  Assist 1.1 的 [Tool Catalog](https://docs.hex-rays.com/add-ons/assist/reference/tool-catalog) 写成，
  遇到 unknown tool 时模型被要求先看自己有哪些工具再改调用。
- `open_in_ida` 在 Windows 上无自动发现（在设置区填绝对路径）；macOS 自动发现不识别非 `.app` 形态的自定义安装（同样用设置区覆盖）。
- 多个 IDA 实例/数据库同时打开时，Mesh 会把请求路由到当前选中的数据库；模型会先 `list_databases` + `use_database` 固定目标，但极端情况下仍以 IDA 里的 Linked 状态为准。
- 浏览器半体（设置区）依赖 Plugins 页的 `plugins.bundle.config` 槽位与 `configForms` 服务（DSH 0.2.x web）；客户端改动需刷新页面。
- 预设花名册与激活诊断在浏览器 Remote 之后，命令行无法单独触发一次「用该预设的会话」。
- 遗留后端 [ida-pro-mcp](https://github.com/mrexodia/ida-pro-mcp) 不再是适配目标；如需并存，给 `ida-scope` 行加 `allowedToolPrefixes: ['mcp__ida-pro__']`，但 persona 工具表与其名字不匹配，不推荐。
