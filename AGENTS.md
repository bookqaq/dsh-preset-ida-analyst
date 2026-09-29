# AGENTS.md

面向在本仓库中工作的 AI 编码代理与人类贡献者的说明。

## 仓库简介

本仓库是一个 [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh)（DSH）Agent 预设包：
`@bookqaq/dsh-ida-analyst-preset`，预设 id 为 `ida-analyst`。它通过一个 cordis patch 声明一个
「IDA Pro 逆向分析师」预设，并把该预设会话的工具面收敛到 `mcp__ida-pro__*`（IDA Pro MCP server）
加少量基础文件/任务工具。预设只消费宿主平面已配置的 `ida-pro` MCP server，不自行建立连接。

## 目录结构

```
dsh-preset-ida-analyst/
├── package.json          # bundle 清单：dsh.bundle.patch 指向 cordis.patch.yml
├── cordis.patch.yml      # 唯一的 insert 行：preset 声明 + 全部子插件（persona、scope、压缩链等）
├── scope.mjs             # 本预设唯一的自定义代码：工具面收敛（restrict + guard）
├── test/scope.test.mjs   # 单元测试：白名单/黑名单/降级/校验，纯逻辑，无运行时依赖
├── test/preflight.mjs    # 装机前自检：patch 结构 + 子行模块解析 + 各包 Config schema 校验
└── README.md
```

## 常用命令

```bash
npm test            # 运行 test/scope.test.mjs 单元测试（node --test，无第三方依赖）
npm run preflight   # 装机前自检（默认读 ~/.dsh/profiles/web profile）
```

没有构建步骤；Node 内置模块 + ESM 即全部运行时。

## 修改约定

- **cordis.patch.yml 是权威来源**：预设身份、提示词（persona）、子插件列表都在这里。
  它必须是单条 `insert`，且每个子行的 `name` 都指向真实存在的 DSH 包、`config` 都通过该包自己的
  Config schema（`preflight.mjs` 会校验）。
- **scope.mjs 是唯一允许的自定义代码**：修改后必须保持 `npm test` 全绿，且不得引入任何 npm 依赖。
- 提示词中的 IDA 工具名（如 `decompile`、`xrefs_to`）随 ida-pro MCP server 版本变化；
  修改工具相关文案前，先对照实际 server 暴露的工具清单。
- 面向用户的文档写中文 README；代码注释与 patch 注释用英文，风格与现有内容保持一致。
- 不要在本仓库内写入具体二进制/项目名；README 与示例保持通用。

## 验证清单（提交前）

1. `npm test` 通过。
2. `npm run preflight` 通过（需要本机已安装 DSH profile）。
3. 若改了 `cordis.patch.yml` / `scope.mjs` / persona：新建一个 DSH 会话，确认预设可加载、
   工具目录已收敛（没有 `web_search`/`bash`/`ssh_*` 等外来工具）。

## 发布

- 版本号在 `package.json` 的 `version`；发布前同步更新 README。
- 本包以 `link:` 方式安装进 DSH profile，安装后目录不可移动/删除（见 README）。
