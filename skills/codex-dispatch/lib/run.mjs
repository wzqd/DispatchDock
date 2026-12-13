import { spawn } from 'node:child_process';
import { appendFileSync, writeFileSync, readFileSync, renameSync } from 'node:fs';
import { relative, resolve as resolvePath } from 'node:path';
import { createInterface } from 'node:readline';
import { connection, projectHelp, viaProject } from './project.mjs';
import { configCommand, homeDirectory, loadConfig, readConfig } from './config.mjs';
import { dispatcher, parseArgs, taskDetails } from './options.mjs';
import { recordPaths, registryWriter } from './records.mjs';
import { clip, formatProgress, progressFooter, progressHeader } from './progress.mjs';
import { openWatch, shouldWatch, viewerTakesOver } from './watch.mjs';
import { acceptsManaged, viewerApp, managedEnvironment, validRequest, existingPaths, handoff, fallbackMessage, managedMessage, overrideKeys } from './managed.mjs';
import { printCompletion } from './completion.mjs';
import { waitForTask } from './wait.mjs';
import { stopTask } from './stop.mjs';
import { killProcessTree } from './process.mjs';
import { canonicalPath } from './paths.mjs';

export async function run({ adapter, scriptPath, args = process.argv.slice(2), env = process.env, root = process.cwd() }) {
  const control = ['--config','--check','--wait','--stop','--run-request'].includes(args[0]);
  const direct = control ? null : parseArgs(args);
  const agy = dispatcher(direct?.opts.host,env,scriptPath ?? '').host === 'antigravity';
  if (args[0] !== '--run-request' && (!env.CODEX_DRY_RUN || control)) {
    if (agy || args[0] === '--check') {
      const link = connection(root);
      if (link) return viaProject(root,args,link);
      if (args[0] === '--check') throw Error('当前目录没有可用的项目连接。' + projectHelp);
    }
    if (control && (agy || args[0] === '--config')) {
      const state = readConfig(homeDirectory(env));
      if (state.denied) throw Error('无法读取配置（'+state.reason+'），未采用内置默认值，未派发。' +
        (agy ? projectHelp : '请检查当前终端的文件访问权限。'));
    }
  }
  if (args[0] === '--stop') {
    if (args.length !== 2 || !args[1] || args[1].startsWith('--')) throw Error('用法：node codex-task.mjs --stop <记录名>');
    return stopTask(homeDirectory(env), root, args[1]);
  }
  if (args[0] === '--wait') {
    if (args.length > 2 || args[1]?.startsWith('--')) throw Error('用法：node codex-task.mjs --wait [记录名]');
    return waitForTask(homeDirectory(env), root, args[1]);
  }
  if (args[0] === '--config') { console.log(configCommand(args.slice(1), env)); return 0; }
  let requestFile = args[0] === '--run-request' ? args[1] : null;
  if (requestFile) {
    if (!requestFile.endsWith('.claimed.json')) return 0;
    const running = requestFile.replace(/\.claimed\.json$/, '.running.json');
    try { renameSync(requestFile, running); } catch { return 0; }
    requestFile = running;
  }
  const request = requestFile ? JSON.parse(readFileSync(requestFile, 'utf8')) : null;
  if (request && !validRequest(request)) throw Error('请求文件无效');
  if (request) root = request.repo;
  const parsed = request ? { task: request.args.task, extra: request.args.extra, opts: { name: request.name, thread: request.args.thread, newThread: request.args.newThread, background: request.args.background, review: request.args.review, ...(request.args.role ? { role: request.args.role } : {}) } } : direct;
  const details = taskDetails(root, parsed);
  const dryRun = !request && !!env.CODEX_DRY_RUN;
  const started = Date.now();
  const home = homeDirectory(env);
  // 权限拒绝时不创建空的任务记录。预览模式不读取配置。
  const state = request ? { settings: { ...request.settings, watchWindow: 'never' }, warning: null, config: {} }
    : dryRun ? {} : loadConfig(home, parsed.opts, env);
  if (state.denied) throw Error('无法读取配置（'+state.reason+'），未采用内置默认值，未派发。' +
    (agy ? projectHelp : '请检查当前终端的文件访问权限。'));
  const paths = request ? existingPaths(root, request.name) : recordPaths(root, details.name, progressHeader(details.title, details.role?.name, started), dryRun);
  if (dryRun) {
    console.log(`记录名：${paths.name}\n----\n${details.prompt}\n----（接着已有同样完整说明的对话时，改发：）\n${details.shortPrompt}`);
    return 0;
  }
  console.log(`记录名：${paths.name}\n进度：${paths.progress}`);
  const registry = registryWriter(home);
  const { settings, warning, config, sources } = state;
  const overrides = request ? request.args.overrides ?? [] :
    overrideKeys.filter(key => sources[key] === '命令行' || sources[key].startsWith('环境变量 '));
  writeFileSync(paths.raw, '');
  writeFileSync(paths.events, '');
  const interactive = !!process.stdout.isTTY;
  const progress = (text, at = Date.now()) => {
    const line = `[${new Date(at).toLocaleTimeString('zh-CN', { hour12: false })}] ${text}`;
    appendFileSync(paths.progress, `${line}\n`);
    if (interactive) console.log(line);
  };
  if (warning) { progress(warning); if (!interactive) console.log(warning); }
  let pendingHandoff = request ? managedMessage(request.app) : null;
  const logHandoff = () => {
    if (pendingHandoff) progress(pendingHandoff);
    pendingHandoff = null;
  };
  if (!adapter.execute) logHandoff();
  const id = request?.id ?? `${paths.name}-${started}-${process.pid}`;
  const source = request?.dispatcher ?? dispatcher(parsed.opts.host, env, scriptPath);
  if (!request && acceptsManaged(home, config.managed === true)) {
    const app = viewerApp(home);
    const announce = text => { if (text === managedMessage(app)) console.log(text); else { progress(text); if (!interactive) console.log(text); } };
    const result = await handoff(home, { v: 1, id, app, at: started, script: scriptPath, node: process.execPath, repo: root, name: paths.name,
      args: { task: parsed.task, extra: parsed.extra, role: parsed.opts.role ?? null, spec: details.spec, thread: parsed.opts.thread ?? null, newThread: !!parsed.opts.newThread, background: !!parsed.opts.background, ...(parsed.opts.review && { review: true }), overrides },
      settings: Object.fromEntries(['model','effort','tier','sandbox','path'].map(key => [key, settings[key]])), dispatcher: source, env: managedEnvironment(env) }, announce,
      { startTimeout: Number(env.CODEX_DISPATCH_TEST_START_TIMEOUT_MS) > 0 ? Number(env.CODEX_DISPATCH_TEST_START_TIMEOUT_MS) : 15000 });
    if ('exit' in result) {
      return printCompletion(result.exit, paths);
    }
    const fallback = fallbackMessage(result.reason, app);
    if (adapter.execute) { pendingHandoff = fallback; if (!interactive) console.log(fallback); }
    else announce(fallback);
  }
  const detection = await adapter.detect({ env, settings });
  registry({ event: 'start', id, repo: root, name: paths.name, spec: details.spec ? relative(canonicalPath(root), canonicalPath(resolvePath(root, details.spec))).replaceAll('\\', '/') : null,
    title: details.title, role: details.role?.name ?? null, pid: process.pid, started,
    progress: paths.progress, report: paths.report, raw: paths.raw, model: settings.model, effort: settings.effort, tier: settings.tier,
    agent: adapter.id, agentVersion: detection.version, sandbox: settings.sandbox, events: paths.events,
    dispatcher: source, ...(parsed.opts.review && { review: true }), ...(request ? { managed: true } : {}),
  });
  if (source.host === 'antigravity') progress('派活方：Antigravity');
  if (parsed.opts.review) progress('只读评审：独立对话，禁止写入和提权');
  let seq = 0, lastSay = null;
  const errors = [];
  const emit = (event, at = Date.now()) => {
    const unified = { ...event, v: 1, seq: ++seq, at };
    appendFileSync(paths.events, `${JSON.stringify(unified)}\n`);
    if (event.kind === 'say') lastSay = event.text;
    if (event.kind === 'error') errors.push(event.text);
    for (const line of formatProgress(unified)) progress(line, at);
  };
  const finish = (code, signal) => {
    logHandoff();
    if (!adapter.writesReport && lastSay !== null) writeFileSync(paths.report, lastSay);
    const minutes = ((Date.now() - started) / 60000).toFixed(1);
    appendFileSync(paths.progress, progressFooter(code, minutes, paths.report));
    registry(signal ? { event: 'interrupted', id, signal, at: Date.now() } : { event: 'end', id, exit: code, at: Date.now(), minutes: Number(minutes) });
    // 后台派发时进度不打印到标准输出；失败原因放在退出码前面，派活方不用翻日志就能看到。
    if (code !== 0 && !interactive) for (const text of errors) console.log(`出错：${clip(text)}`);
    console.log(`exit=${code} report=${paths.report}`);
    return code ?? 1;
  };
  if (adapter.execute) {
    const children = new Set();
    const spawned = (pid, primary = true) => {
      if (pid) children.add(pid);
      if (primary) registry({ event: 'spawned', id, codexPid: pid ?? null, agentPid: pid ?? null, at: Date.now() });
      return () => children.delete(pid);
    };
    let stopping = false;
    const handlers = ['SIGINT','SIGTERM','SIGBREAK','SIGHUP'].map(signal => {
      const handler = async () => {
        if (stopping) return;
        stopping = true;
        await Promise.allSettled([...children].map(pid => killProcessTree(pid)));
        appendFileSync(paths.progress, `\n=== 派发脚本收到 ${signal}，被外部中断 ===\n`);
        registry({ event: 'interrupted', id, signal, at: Date.now() });
        process.exit(1);
      };
      process.on(signal, handler);
      return [signal, handler];
    });
    if (shouldWatch({ platform: process.platform, interactive, policy: settings.watchWindow, takeover: viewerTakesOver(home) })) openWatch(paths.name, paths.progress);
    const write = event => {
      const at = Date.now();
      appendFileSync(paths.raw, JSON.stringify({ ...event, _at: at }) + '\n');
      if (event.type !== 'thread.started') logHandoff();
      for (const mapped of adapter.mapLine(JSON.stringify(event), { root })) emit(mapped, at);
    };
    try {
      const result = await adapter.execute({ root, home, id, title: details.title, role: details.role?.name ?? null, prompt: details.prompt,
        instructions: details.instructions, shortPrompt: details.shortPrompt,
        settings, opts: parsed.opts, projectManaged: /^agy-[a-f0-9-]{36}$/.test(id), explicitSettings: overrides.length > 0, env, detection, spawned, write,
        thread: data => registry({ event: 'thread', id, ...data, at: Date.now() }),
        announce: text => { progress(text); if (!request && !interactive) console.log(text); },
      });
      if (!stopping) return finish(result.code, result.signal);
    } catch (error) {
      if (!stopping) { write({ type: 'error', message: error.message }); return finish(1); }
    } finally { if (!stopping) for (const [signal, handler] of handlers) process.off(signal, handler); }
    // 信号处理器在整棵子进程树退出后记录中断。
    return await new Promise(() => {});
  }
  let command;
  try { command = adapter.command({ root, report: paths.report, prompt: details.prompt, settings, detection, env }); }
  catch (error) { emit({ kind: 'error', text: `启动 Codex 失败：${error.message}` }); return finish(1); }
  if (shouldWatch({ platform: process.platform, interactive, policy: settings.watchWindow, takeover: viewerTakesOver(home) })) openWatch(paths.name, paths.progress);
  return await new Promise(resolve => {
    let child;
    try {
      child = spawn(command.executable, command.args, { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true });
    } catch (error) { emit({ kind: 'error', text: `启动 Codex 失败：${error.message}` }); resolve(finish(1)); return; }
    registry({ event: 'spawned', id, codexPid: child.pid ?? null, agentPid: child.pid ?? null, at: Date.now() });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    createInterface({ input: child.stdout }).on('line', line => {
      const at = Date.now();
      let event;
      try { event = JSON.parse(line); } catch { /* 非 JSON 行仍保留原文。 */ }
      appendFileSync(paths.raw, `${event && typeof event === 'object' && !Array.isArray(event) ? JSON.stringify({ ...event, _at: at }) : line}\n`);
      for (const mapped of adapter.mapLine(line, { root })) emit(mapped, at);
    });
    // 保留旧行为：stderr 原样存入 raw，不当成 stdout 的事件流。
    let stderr = '';
    child.stderr.on('data', chunk => { appendFileSync(paths.raw, chunk); stderr = (stderr + chunk).slice(-4096); });
    let failed = false;
    child.on('error', error => { failed = true; emit({ kind: 'error', text: `启动 Codex 失败：${error.message}` }); });
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') emit({ kind: 'error', text: error.message });
    });
    let stopping = false;
    const signals = ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'];
    const handlers = signals.map(signal => {
      const handler = async () => {
        if (stopping) return;
        stopping = true;
        try { if (child.pid) await killProcessTree(child.pid); }
        catch { /* 结束失败仍记录中断并退出，平台函数有总时限。 */ }
        finally {
          try { appendFileSync(paths.progress, `\n=== 派发脚本收到 ${signal}，被外部中断 ===\n`); } catch { /* 不阻塞退出。 */ }
          registry({ event: 'interrupted', id, signal, at: Date.now() });
          process.exit(1);
        }
      };
      process.on(signal, handler);
      return [signal, handler];
    });
    child.stdin.end(command.stdin, 'utf8');
    // close 在 stdout/stderr 完全排空后触发，避免 exit 提前丢掉最后的汇报事件。
    child.on('close', code => {
      if (stopping) return;
      for (const [signal, handler] of handlers) process.off(signal, handler);
      // 干活方启动即退出时，原因往往只在 stderr 里（例如 Codex 拒绝在非 git 目录运行），补成出错事件。
      if (!failed && code !== 0) {
        const tail = stderr.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-5).join('\n');
        if (tail) emit({ kind: 'error', text: tail });
        const hint = tail && adapter.failureHint?.(stderr);
        if (hint) emit({ kind: 'error', text: hint });
      }
      resolve(finish(failed ? 1 : code));
    });
  });
}
