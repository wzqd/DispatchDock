<!-- host:dispatch -->
3. **派发**。用 Antigravity 的 `run_command` 在仓库根目录执行，显式加 `--host antigravity`。技能目录取本文件所在目录。例如
   ```
   node "<技能目录>/codex-task.mjs" docs/specs/012-xxx.md --role engineering --host antigravity
   ```
   支持后台命令时让命令转入后台，记下任务标识和脚本输出的实际记录名。只有同步执行时就等它返回。命令需要授权时遵守宿主的权限设置。
<!-- /host:dispatch -->

<!-- host:wait -->
5. **等到结束**。用 `manage_task` 等后台命令，或读进度文件末尾。会话恢复后可用下文的 `--wait`。不要重复派发，不要改 Codex 正在处理的文件。检查命令的退出码，再用 `read_file` 或当前可用的文件读取工具读汇报，不能只看宿主显示的成功状态。
<!-- /host:wait -->

<!-- host:interrupt -->
- Windows 上受限终端可能无法初始化 Codex 的本地状态。遇到这种情况，用 DispatchDock 的连接页安装或更新技能，在设置中开启托管，保持软件运行后再试。不要放宽权限。
- 直接派发时不要假定退出 Antigravity 后子进程还会继续。需要关掉会话就先开启托管，确认进度中写了已接管。中断后检查现有改动，确认任务已停止再决定是否续做。
<!-- /host:interrupt -->
