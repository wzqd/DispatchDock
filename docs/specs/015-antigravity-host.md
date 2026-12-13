# 015 Antigravity 当派活方：Antigravity + Codex

状态：已验收（0.1.13，用户确认只做两方搭配，见末尾「评审和验收记录」）

## 背景

- 用户 2026-12-12 提出让 DispatchDock 支持 Antigravity（Google 的 agent 工具，命令行是 `agy`，模型如 Gemini 4 Neon）和 Codex 协作。
- Codex 先写了一份讨论稿（本机临时文件，不进仓库），方案是双向派发：Codex 请 Neon 只读评审、Antigravity 把实现派给 Codex，还允许「Claude Code → Codex → Neon 评审」这样的三方串联。
- **用户 2026-12-12 定：只要两方搭配，不要三方混合。** 也就是 Claude Code + Codex，或者 Antigravity + Codex。

## 决定

1. **一个项目同一时间只用一对。** 派活方（设计负责人）是 Claude Code 或 Antigravity，干活方（工程负责人）始终是 Codex。Devin 照旧作为派活方支持。
2. **Antigravity 和 Claude Code、Devin 坐同一个位置**：装同一份技能，在 Antigravity 里由它的模型担任设计负责人，用 `codex-dispatch` 把工作派给 Codex。两方的合作靠现有流程：Codex 评审设计负责人的任务说明草案，设计负责人验收 Codex 的成果（`dual-role-workflow`）。
3. **不做**（讨论稿里有，这次去掉）：
   - Codex 反过来派活给 Antigravity / Neon；Antigravity 当干活方（`agy` 适配器、`--target`、`--intent`）。
   - 被派出的任务再派活（派发链）、三方串联、Codex 自主请第三方评审。
   - 想同时用 Claude Code 和 Antigravity 当设计负责人：不支持，也不做防护；两个都装了技能时，由用户自己选在哪边开始。

## 要做的

### 1. 识别派活方

- 协议 `dispatcher.host` 新值 `"antigravity"`；命令行 `--host antigravity`。
- 自动识别顺序在现有的基础上加一项：Claude Code 的环境变量 > **Antigravity 的识别方式** > 脚本路径含 `devin` > `unknown`。【评审时核实】Antigravity 运行命令时有没有可靠的环境变量，或者技能装在哪个目录能从脚本路径认出来；有没有可用的会话 ID（没有就写 null，和 Devin 一样）。

### 2. 安装技能

- 安装器和监控软件的连接页检测 Antigravity、显示已装版本，一键安装、更新、备份、回退，和 Devin 一样。
- 【评审时核实】Antigravity 全局技能目录的官方位置（本机看到用户自己装的技能在 `~/.gemini/config/skills`），Antigravity 的桌面版和命令行是不是共用这个目录，Windows 和 macOS 分别在哪。
- 只装全局目录，不往项目里写 `.agents/skills/`。

### 3. 技能正文的宿主差异

新建 `skills/_hosts/antigravity/`，写出 `codex-dispatch.md` 和 `dual-role-workflow.md` 的差异段（规则见 `skills/_hosts/README.md`）。正文归设计负责人，所以：

- 【评审时核实】并给出建议文字：frontmatter 里工具名怎么写；Antigravity 怎么在后台运行一条命令、怎么知道它结束、怎么读它的输出（对应 `host:dispatch`、`host:wait`）；会话关掉会不会连带结束子进程（`host:interrupt`）；它会不会自动读仓库的 `AGENTS.md`（`host:agents-md`）；它怎么看截图和网页（`host:look`）。
- 设计负责人根据评审定稿差异文件，再派实现。

### 4. 监控软件

- 文案里所有"Claude Code、Devin"的地方加上 Antigravity（空列表说明、首次引导、关于页、托管开关说明），派活方显示为 `Antigravity`。文案由设计负责人在确认后写进 `app/src/shared/copy.ts`。
- 其余界面不变。

### 5. 协议和需求

确认后由设计负责人改：`docs/protocol.md` 第 2 节 `dispatcher.host` 加 `"antigravity"`；`docs/requirements.md` 第 2 节派活方加 Antigravity；`AGENTS.md` 的 v0.1 支持范围。旧读取方遇到不认识的 `host` 值按 `unknown` 显示（协议原有规则）。

## 不做什么

- 第 3 条「不做」里列的全部。
- 不改 Codex 适配器、对话复用、托管逻辑（014 的范围）。
- 不改用户真实的 Antigravity 设置和技能目录；测试用隔离目录。

## 允许改动的文件（实现阶段）

`skills/codex-dispatch/` 下的脚本（SKILL.md 除外）；`installer/`；`app/src/`（`shared/copy.ts` 除外）；`tests/`；`tools/`；`package.json`、`package-lock.json` 的版本号。`skills/_hosts/antigravity/` 由设计负责人写。

## 验收（实现阶段，评审后细化）

- `npm run verify` 通过。
- 测试：`--host antigravity` 和自动识别都写对 `dispatcher.host`；安装器在隔离目录里装、更新、回退 Antigravity 的技能；合成后的技能没有残留 `<!-- host:` 标记；旧的 `--host` 取值和识别结果不变。
- 截图：连接页显示 Antigravity 和已装版本；任务列表里派活方是 Antigravity 的任务。
- 【实现时核实】在真实 Antigravity 里，用临时 git 仓库和隔离的 `CODEX_DISPATCH_HOME`，从 Antigravity 派一个只读小任务给 Codex：能派出、能等到结束、能读到汇报，进度和记录里的派活方是 Antigravity。装技能用临时目录或用户同意的方式，不覆盖用户已有的技能；要动真实目录时先写明怎么回退，用户确认后再做。

## 评审要回答的问题

1. 第 1～3 节所有【评审时核实】的结论和依据（官方文档链接、本机实测）。
2. `skills/_hosts/antigravity/` 两个差异文件的建议全文。
3. 按"只两方搭配"的范围，实现大概要改哪些地方、风险在哪；有没有哪项做不了。
4. 讨论稿里还有哪些内容在两方搭配下仍然有用，值得放进本任务（只提，不扩大范围）。

## 评审和验收记录 · 0.1.13

- [Antigravity 技能文档](https://antigravity.google/docs/skills/)给出的全局目录是 `~/.gemini/config/skills`，CLI 和桌面使用同一目录。Windows 取用户配置目录，macOS 取用户主目录。只检测和安装全局位置。真实测试例外地把技能装进临时仓库，不触碰真实技能。安装器按宿主合成正文，移除 Claude 专用的工具权限和参数提示。
- [项目规则发现](https://antigravity.google/docs/customization-discovery/)支持 `AGENTS.md`。实际使用的差异段见 [派发技能](../../skills/_hosts/antigravity/codex-dispatch.md)和[双角色流程](../../skills/_hosts/antigravity/dual-role-workflow.md)。检查截图或网页前确认宿主提供相应工具。会话关闭后直接运行的子进程能否持续没有保证，需要跨会话运行时用托管。
- [CLI 非交互模式](https://antigravity.google/docs/cli/headless/)实测 agy 1.5.30 的 `run_command` 环境里有 `ANTIGRAVITY_AGENT` 和 `ANTIGRAVITY_CONVERSATION_ID`。按显式宿主、Claude 环境、Antigravity 环境或安装目录、Devin 路径的顺序识别。缺会话标识就留空。不要把宿主的完整环境写入请求。
- `node tools/verify-antigravity.mjs` 用 `gemini-4-neon-high` 读技能、执行临时仓库内的派发命令、等待并用 `read_file` 读回报告。实际执行方为 `gpt-6.3-astra`，只读、托管，模型和强度来自本机配置。核验了清单、进度、具体反例和原文件未变。仅看 agy 的退出码或 SUCCESS 不能证明派发成功。
- 真实 Windows 验收发现直接派发受限，见 [016](016-antigravity-managed.md)。后台只读终端也可能没有命令运行时，短文档随评审请求发送，见 [017](017-paired-review.md)。没有验证 Antigravity 桌面版、macOS 真机或真实会话关停。没有反向派发或串联第三方。
