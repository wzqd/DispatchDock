<!-- host:dispatch -->
3. **派发**。用 Antigravity 的 `run_command` 在仓库根目录执行，显式加 `--host antigravity`。技能目录取本文件所在目录。先确认已经打开用户要处理的 Git 仓库。没有工作区时让用户打开项目，不在技能目录或用户目录里派发。

   Windows 受限终端第一次派发前，先运行 `node "<技能目录>/codex-task.mjs" --check`。看到「项目通信成功，托管已开启」后，可用 `--config` 只读核对默认值。检查不通过时，按下方说明连接项目，不要尝试修改权限或改用另一份配置。普通终端能直接访问配置和 Codex 时仍可独立派发。

   例如
   ```
   node "<技能目录>/codex-task.mjs" docs/specs/012-xxx.md --role engineering --host antigravity
   ```
   支持后台命令时让命令转入后台，记下任务标识和脚本输出的实际记录名。只有同步执行时就等它返回。命令需要授权时遵守宿主的权限设置。
<!-- /host:dispatch -->

<!-- host:wait -->
5. **等到结束**。用 `manage_task` 等后台命令，或读进度文件末尾。会话恢复后可用下文的 `--wait`。不要重复派发，不要改 Codex 正在处理的文件。检查命令的退出码，再用 `read_file` 或当前可用的文件读取工具读汇报，不能只看宿主显示的成功状态。
<!-- /host:wait -->

<!-- host:interrupt -->
- 遇到 `EPERM`、`EACCES` 或项目连接不可用，请用户在 DispatchDock「连接 → Antigravity」更新技能，点「连接项目…」并选择当前可信 Git 仓库根目录，确认开启托管。保持 DispatchDock 运行，在该目录新开会话重做 `--check`。项目连接不支持写配置或指定 `--thread`。需要更改默认值时请用户使用设置页。
- 派发后连接中断时，先在任务列表确认工作状态。重新连接原项目后，用 `--wait <记录名>` 取回结果。不要因为终端超时再次派发。
- 直接派发时不要假定退出 Antigravity 后子进程还会继续。需要关掉会话就先开启托管，确认进度中写了已接管。中断后检查现有改动，确认任务已停止再决定是否续做。
<!-- /host:interrupt -->
