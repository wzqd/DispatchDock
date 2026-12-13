import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createPlan, executePlan } from '../installer/lib/install.mjs';
import { createManaged } from '../app/src/main/managed.mjs';
import { handoff, terminalReader, managedEnvironment, validRequest, viewerApp, managedMessage } from '../skills/codex-dispatch/lib/managed.mjs';
import { registryWriter } from '../skills/codex-dispatch/lib/records.mjs';
import { killProcessTree } from '../skills/codex-dispatch/lib/process.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const rows = home => { try { const s = fs.readFileSync(path.join(home, 'runs.jsonl'), 'utf8'); return s.slice(0, s.lastIndexOf('\n')).split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
async function until(fn, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const result = fn(); if (result) return result; await delay(25); }
  throw Error('隔离测试等待超时');
}
async function fixture(t, { exit = 0, duration = 150, stderr = '', tree = false, gated = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatchdock-managed-'));
  const home = path.join(base, 'home'), repo = path.join(base, 'repo'), host = path.join(base, 'host');
  for (const dir of [home, repo, host]) fs.mkdirSync(dir);
  const env = { ...process.env, CODEX_DISPATCH_HOME: home, USERPROFILE: base, HOME: base, APPDATA: path.join(base, 'appdata'),
    CLAUDE_CONFIG_DIR: host, CODEX_HOME: path.join(base, 'codex'), XDG_CONFIG_HOME: path.join(base, 'xdg'), CODEX_NO_WATCH: '1' };
  for (const key of ['CODEX_DRY_RUN','CODEX_MODEL','CODEX_EFFORT','CODEX_TIER','CODEX_SANDBOX','CODEX_DISPATCH_TEST_AGENT','NODE_OPTIONS','ELECTRON_RUN_AS_NODE']) delete env[key];
  const agent = path.join(base, 'fake-agent.cjs');
  if (tree) fs.writeFileSync(path.join(base, 'descendant.cjs'), `require('node:fs').writeFileSync(require('node:path').join(__dirname,'descendant.json'),JSON.stringify({pid:process.pid}));setInterval(()=>{},1000);`);
  fs.writeFileSync(path.join(base, 'agent.json'), JSON.stringify({ exit, duration, stderr, gated, tree, report: '隔离汇报' }));
  fs.copyFileSync(path.join(root,'tests/fixtures/app-server.txt'), agent);
  await execute('git',['init','--quiet',repo]);
  const configFile = path.join(home, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ v: 1, managed: true, watchWindow: 'never', agents: { codex: { path: agent } } }));
  fs.writeFileSync(path.join(home, 'viewer.json'), JSON.stringify({ pid: process.pid, acceptsManaged: true, suppressWatchWindow: true }));
  executePlan(createPlan({ env, host: 'claude-code', skill: 'codex-dispatch' }), { env });
  const script = path.join(host, 'skills/codex-dispatch/codex-task.mjs');
  const children = new Set(), services = [];
  function launch(file = script, args = ['隔离任务', '--name', 'managed-test'], overrides = {}) {
    if (args.length && !args[0].startsWith('--')) args = [...args, '--background'];
    const child = spawn(process.execPath, [file, ...args], { cwd: repo, env: { ...env, ...overrides }, stdio: ['ignore','pipe','pipe','ipc'], windowsHide: true, shell: false });
    children.add(child);
    let stdout = '', stderr = '';
    child.stdout.on('data', b => stdout += b); child.stderr.on('data', b => stderr += b);
    child.done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve({ code, stdout, stderr })); });
    return child;
  }
  async function service() { const errors = []; const s = await createManaged(root, env, e => errors.push(e)); s.start(); services.push(s); return { s, errors }; }
  t.after(async () => {
    services.forEach(s => s.close());
    for (const child of children) if (child.exitCode === null && child.signalCode === null && alive(child.pid)) child.kill();
    // 只清理本 fixture 启动并记录的执行者，绝不按进程名终止。
    for (const r of rows(home).filter(r => r.event === 'start' && r.managed)) if (alive(r.pid)) {
      if (process.platform === 'win32') await execute('taskkill.exe', ['/PID', String(r.pid), '/T', '/F'], { windowsHide: true }).catch(() => {});
      else process.kill(r.pid);
    }
    assert.ok(path.relative(os.tmpdir(), base).startsWith('dispatchdock-managed-'));
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { base, home, repo, env, script, agent, configFile, launch, service };
}

test('托管完整流程：退出码、唯一清单、执行者 PID、预计算配置、进度和清理', async t => {
  const f = await fixture(t, { exit: 7, stderr: 'Not inside a trusted directory' }); const { errors } = await f.service();
  const waiter = f.launch(f.script, ['隔离任务','补充说明','--name','managed-test','--model','explicit-model'], { CODEX_EFFORT: 'high' });
  const result = await waiter.done;
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stdout, /^记录名：managed-test\r?\n进度：/);
  assert.match(result.stdout, /托管：任务已交给 DispatchDock/);
  // 托管时出错原因也要回到等待者的输出里。
  assert.match(result.stdout, /出错：Not inside a trusted directory\r?\nexit=1 /);
  const records = rows(f.home); assert.deepEqual(records.map(r => r.event), ['start','spawned','thread','end']);
  const [start, spawned, , end] = records;
  assert.equal(start.managed, true); assert.notEqual(start.pid, waiter.pid); assert.equal(end.exit, 1);
  assert.equal(start.model, 'explicit-model'); assert.equal(start.effort, 'high');
  const echo = json(path.join(f.base, 'echo.json')); assert.equal(spawned.agentPid, echo.pid); assert.equal(echo.prompt, '执行中不要弹出让用户选择或确认的提示。小的不一致（例如工具、浏览器的名字和任务说明写法不同，但显然是同一个东西）自己判断后继续，在汇报里写明；只有真正必须用户决定的事（付款、对外发布、登录、验证码、改账号设置等）才停下：直接结束本轮，在汇报里说明原因，不要弹窗等用户选。\n任务：\n隔离任务\n补充说明'); assert.equal(echo.home, f.env.CODEX_HOME);
  const progress = fs.readFileSync(start.progress, 'utf8'); assert.equal((progress.match(/托管：任务已交给/g) || []).length, 1); assert.match(progress.trimEnd(), /=== Codex 结束：exit=1.*===$/);
  await until(() => fs.readdirSync(path.join(f.home, 'managed')).length === 0); assert.deepEqual(errors, []);
});

for (const kind of ['outside','modified','node']) test(`托管拒绝 ${kind}：等待者立即回退且只运行一次`, async t => {
  const f = await fixture(t);
  let script = f.script;
  if (kind === 'outside') script = path.join(root, 'skills/codex-dispatch/codex-task.mjs');
  if (kind === 'modified') fs.appendFileSync(path.join(path.dirname(script), 'lib/progress.mjs'), '\n// 隔离测试修改\n');
  const waiter = f.launch(script);
  await until(() => fs.existsSync(path.join(f.home, 'managed')) && fs.readdirSync(path.join(f.home, 'managed')).some(s => s.endsWith('.request.json')));
  if (kind === 'node') {
    const requestFile = path.join(f.home, 'managed', fs.readdirSync(path.join(f.home, 'managed')).find(s => s.endsWith('.request.json')));
    fs.writeFileSync(requestFile, JSON.stringify({ ...json(requestFile), node: path.join(f.base, 'missing/node.exe') }));
  }
  const before = Date.now(); await f.service();
  const result = await waiter.done;
  assert.equal(result.code, 0, result.stderr); assert.ok(Date.now() - before < 4000);
  assert.match(result.stdout, kind === 'node' ? /没有接手（node 路径无效）/ : /没有接手（派发脚本不是由 DispatchDock 安装的，或者被改过）/);
  const all = rows(f.home); assert.deepEqual(all.map(r => r.event), ['start','spawned','thread','end']); assert.equal(all[0].managed, undefined); assert.equal(all[0].pid, waiter.pid);
  assert.match(fs.readFileSync(all[0].progress, 'utf8'), /改为直接运行/);
});

test('五秒超时：收回请求并直接运行', async t => {
  const f = await fixture(t), before = Date.now(), waiter = f.launch();
  const result = await waiter.done;
  assert.equal(result.code, 0, result.stderr); assert.ok(Date.now() - before >= 5000); assert.ok(Date.now() - before < 9000);
  assert.match(result.stdout, /没有接手（超时）/); assert.equal(rows(f.home)[0].pid, waiter.pid);
  assert.ok(fs.readdirSync(path.join(f.home, 'managed')).some(s => s.endsWith('.withdrawn.json')));
  await f.service(); await until(() => !fs.readdirSync(path.join(f.home, 'managed')).length);
});

test('认领后执行者启动失败写 rejected，等待者立即回退且只运行一份', async t => {
  const f = await fixture(t), waiter = f.launch();
  const requestFile = await until(() => {
    const dir = path.join(f.home, 'managed');
    if (!fs.existsSync(dir)) return null;
    const name = fs.readdirSync(dir).find(s => s.endsWith('.request.json')); return name && path.join(dir, name);
  });
  const invalidNode = path.join(f.base, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.writeFileSync(invalidNode, '本文件不是可执行程序');
  fs.writeFileSync(requestFile, JSON.stringify({ ...json(requestFile), node: invalidNode }));
  const before = Date.now();
  await f.service();
  const rejected = requestFile.replace('.request.json', '.rejected.json');
  await until(() => fs.existsSync(rejected) && typeof json(rejected).reason === 'string');
  assert.match(json(rejected).reason, /启动 Codex 失败/);
  const result = await waiter.done;
  assert.equal(result.code, 0, result.stderr); assert.match(result.stdout, /没有接手（启动 Codex 失败/);
  assert.ok(Date.now() - before < 4000);
  assert.deepEqual(rows(f.home).map(r => r.event), ['start','spawned','thread','end']); assert.equal(rows(f.home)[0].pid, waiter.pid);
  assert.equal(rows(f.home)[0].managed, undefined);
});

async function requestFrom(f) {
  return until(() => {
    const dir = path.join(f.home, 'managed');
    if (!fs.existsSync(dir)) return null;
    const name = fs.readdirSync(dir).find(s => s.endsWith('.request.json'));
    return name && path.join(dir, name);
  });
}

for (const [label, app, expected] of [
  ['默认名字', 'DispatchDock', 'DispatchDock'],
  ['其他名字', '  示例监控器  ', '示例监控器'],
  ['空', ' \t ', 'DispatchDock'],
  ['缺失', undefined, 'DispatchDock'],
  ['超长', '监控🚀'.repeat(20), '监控🚀'.repeat(13) + '监'],
  ['非法类型', 123, 'DispatchDock'],
]) for (const accepted of [true, false]) test(`托管软件名 ${label}：${accepted ? '接手成功' : '拒绝回退'}且输出与进度一致`, async t => {
  const f = await fixture(t), viewer = path.join(f.home, 'viewer.json');
  fs.writeFileSync(viewer, JSON.stringify({ ...json(viewer), app }));
  const waiter = f.launch(), file = await requestFrom(f);
  const request = json(file);
  assert.equal(request.app, expected);
  assert.equal(validRequest(request), true);
  // 请求发出后更换软件名，两端仍使用请求中的快照。
  fs.writeFileSync(viewer, JSON.stringify({ ...json(viewer), app: '后来启动的监控器' }));
  if (accepted) await f.service();
  else {
    fs.writeFileSync(file, JSON.stringify({ ...request, reason: '隔离测试拒绝' }));
    fs.renameSync(file, file.replace('.request.json', '.rejected.json'));
  }
  const result = await waiter.done;
  assert.equal(result.code, 0, result.stderr);
  const message = accepted
    ? `托管：任务已交给 ${expected}，关掉当前会话也不会中断。`
    : `托管：${expected} 没有接手（隔离测试拒绝），改为直接运行`;
  assert.deepEqual(result.stdout.split(/\r?\n/).filter(line => line.startsWith('托管：')), [message]);
  const start = rows(f.home)[0];
  assert.equal(start.managed, accepted ? true : undefined);
  const progress = fs.readFileSync(start.progress, 'utf8').split(/\r?\n/).filter(line => line.includes('托管：'));
  assert.equal(progress.length, 1);
  assert.equal(progress[0].replace(/^\[[^\]]+\] /, ''), message);
});

test('托管快照传递新开、指定对话和后台标志，拒绝冲突或错误类型',async t=>{
  const f=await fixture(t);
  const waiter=f.launch(f.script,['第一轮','--new-thread','--model','example-model'],{CODEX_EFFORT:'high'});
  const request=json(await requestFrom(f));
  assert.deepEqual([request.args.thread,request.args.newThread,request.args.background],[null,true,true]);
  assert.deepEqual(request.args.overrides,['model','effort']);
  for(const fields of [{thread:'id'},{background:'true'},{newThread:1},{overrides:'model'},{overrides:['path']}])
    assert.equal(validRequest({...request,args:{...request.args,...fields}}),false);
  const legacy={...request.args};for(const key of ['thread','newThread','background','overrides']) delete legacy[key];
  assert.ok(validRequest({...request,args:legacy}));
  await f.service();assert.equal((await waiter.done).code,0);
  const id=rows(f.home).find(e=>e.event==='thread').threadId;
  const next=await f.launch(f.script,['第二轮','--thread',id]).done;assert.equal(next.code,0,next.stdout);
  const used=rows(f.home).filter(e=>e.event==='thread').at(-1);
  assert.deepEqual([used.threadId,used.mode,used.runner],[id,'specified','background']);
});

test('旧请求没有 app：执行者使用默认名字，不读取当前 viewer 名字', async t => {
  const f = await fixture(t), waiter = f.launch(), file = await requestFrom(f);
  const request = json(file); delete request.app;
  fs.writeFileSync(file, JSON.stringify(request));
  fs.writeFileSync(path.join(f.home, 'viewer.json'), JSON.stringify({ pid: process.pid, acceptsManaged: true, app: '另一个监控器' }));
  await f.service();
  const result = await waiter.done;
  assert.equal(result.code, 0, result.stderr);
  const message = managedMessage();
  assert.ok(result.stdout.includes(message));
  assert.ok(fs.readFileSync(rows(f.home)[0].progress, 'utf8').includes(message));
});

test('viewer 无法读取或内容无效时软件名回退', async t => {
  const f = await fixture(t), viewer = path.join(f.home, 'viewer.json');
  fs.unlinkSync(viewer);
  assert.equal(viewerApp(f.home), 'DispatchDock');
  for (const content of ['{', 'null', '[]', '{"app":false}']) {
    fs.writeFileSync(viewer, content);
    assert.equal(viewerApp(f.home), 'DispatchDock');
  }
});

test('请求不写密钥，执行者从软件继承密钥并用请求覆盖普通环境', async t => {
  const f = await fixture(t);
  f.env.OPENAI_API_KEY = 'fake-monitor-key';
  const waiter = f.launch(f.script, ['隔离任务'], { OPENAI_API_KEY: 'fake-waiter-key', CODEX_HOME: path.join(f.base, 'request-codex') });
  const file = await requestFrom(f), text = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(text, /OPENAI_API_KEY|fake-monitor-key|fake-waiter-key/);
  assert.equal(validRequest({ ...json(file), env: { ...json(file).env, OPENAI_API_KEY: 'fake' } }), false);
  await f.service(); assert.equal((await waiter.done).code, 0);
  const echo = json(path.join(f.base, 'echo.json'));
  assert.equal(echo.key, 'fake-monitor-key'); assert.equal(echo.home, path.join(f.base, 'request-codex'));
});

test('认领后未启动：超时收回直接运行，迟到执行者不写任何记录', async t => {
  const f = await fixture(t), waiter = f.launch(f.script, ['隔离任务'], { CODEX_DISPATCH_TEST_START_TIMEOUT_MS: '150' });
  const file = await requestFrom(f), claimed = file.replace('.request.json', '.claimed.json');
  fs.renameSync(file, claimed);
  const before = Date.now(), result = await waiter.done;
  assert.equal(result.code, 0, result.stderr); assert.ok(Date.now() - before >= 150);
  assert.match(result.stdout, /没有接手（软件没有启动任务）/);
  assert.ok(fs.existsSync(claimed.replace('.claimed.json', '.withdrawn.json')));
  const records = fs.readFileSync(path.join(f.home, 'runs.jsonl'), 'utf8');
  const files = fs.readdirSync(path.join(f.repo, '.codex-runs')).map(name => [name, fs.readFileSync(path.join(f.repo, '.codex-runs', name), 'utf8')]);
  const late = await f.launch(f.script, ['--run-request', claimed]).done;
  assert.equal(late.code, 0); assert.equal(late.stdout, ''); assert.equal(late.stderr, '');
  assert.equal(fs.readFileSync(path.join(f.home, 'runs.jsonl'), 'utf8'), records);
  for (const [name, value] of files) assert.equal(fs.readFileSync(path.join(f.repo, '.codex-runs', name), 'utf8'), value);
  assert.deepEqual(rows(f.home).map(r => r.event), ['start','spawned','thread','end']);
});

for (const executorFirst of [true, false]) test(`执行者与收回竞争：执行者先取得运行权=${executorFirst}`, async t => {
  const f = await fixture(t, { duration: 300 });
  const waiter = f.launch(f.script, ['隔离任务'], { CODEX_DISPATCH_TEST_START_TIMEOUT_MS: executorFirst ? '1500' : '100' });
  const file = await requestFrom(f), claimed = file.replace('.request.json', '.claimed.json');
  fs.renameSync(file, claimed);
  if (!executorFirst) await until(() => fs.existsSync(claimed.replace('.claimed.json', '.withdrawn.json')));
  const executor = f.launch(f.script, ['--run-request', claimed]);
  const [a, b] = await Promise.all([waiter.done, executor.done]);
  assert.equal(a.code, 0, a.stderr); assert.equal(b.code, 0, b.stderr);
  assert.deepEqual(rows(f.home).map(r => r.event), ['start','spawned','thread','end']);
  assert.equal(rows(f.home)[0].pid, executorFirst ? executor.pid : waiter.pid);
  assert.equal(fs.existsSync(claimed.replace('.claimed.json', '.running.json')), executorFirst);
});

test('认领后收到拒绝立即回退，不等启动兜底期限', async t => {
  const f = await fixture(t), waiter = f.launch();
  const file = await requestFrom(f), claimed = file.replace('.request.json', '.claimed.json');
  fs.renameSync(file, claimed); await delay(150);
  const rejected = claimed.replace('.claimed.json', '.rejected.json');
  fs.renameSync(claimed, rejected);
  fs.writeFileSync(rejected + '.tmp', JSON.stringify({ ...json(rejected), reason: '隔离测试拒绝' }));
  fs.renameSync(rejected + '.tmp', rejected);
  const before = Date.now(), result = await waiter.done;
  assert.equal(result.code, 0); assert.ok(Date.now() - before < 4000);
  assert.match(result.stdout, /任务已交给 DispatchDock/); assert.match(result.stdout, /没有接手（隔离测试拒绝）/);
  assert.equal(rows(f.home).filter(r => r.event === 'start').length, 1);
});

test('收回与执行者改名并发发生，始终只运行一份', async t => {
  const f = await fixture(t);
  const gate = path.join(f.base, 'executor-gate.mjs');
  fs.writeFileSync(gate, `import {run} from ${JSON.stringify(new URL('../skills/codex-dispatch/lib/run.mjs', import.meta.url).href)};
import {codex} from ${JSON.stringify(new URL('../skills/codex-dispatch/adapters/codex.mjs', import.meta.url).href)};
process.send('ready');process.once('message',async file=>{process.disconnect();process.exitCode=await run({adapter:codex,scriptPath:${JSON.stringify(f.script)},args:['--run-request',file]});});`);
  for (let i = 0; i < 3; i++) {
    const executor = f.launch(gate, []);
    await new Promise(resolve => executor.once('message', resolve));
    const waiter = f.launch(f.script, ['隔离任务','--name',`concurrent-${i}`], { CODEX_DISPATCH_TEST_START_TIMEOUT_MS: '100' });
    const file = await requestFrom(f), request = json(file), claimed = file.replace('.request.json', '.claimed.json');
    fs.renameSync(file, claimed);
    await delay(100); executor.send(claimed);
    const [a, b] = await Promise.all([waiter.done, executor.done]);
    assert.equal(a.code, 0, a.stderr); assert.equal(b.code, 0, b.stderr);
    const records = rows(f.home).filter(r => r.id === request.id);
    assert.deepEqual(records.map(r => r.event), ['start','spawned','thread','end']);
    assert.ok([executor.pid,waiter.pid].includes(records[0].pid));
  }
});

test('执行者使用请求快照：认领前更改默认配置，不影响本次参数与指定 agent', async t => {
  const f = await fixture(t), waiter = f.launch(f.script, ['隔离任务','--model','snapshot-model']);
  await until(() => fs.existsSync(path.join(f.home, 'managed')) && fs.readdirSync(path.join(f.home, 'managed')).some(s => s.endsWith('.request.json')));
  fs.writeFileSync(f.configFile, JSON.stringify({v:1,managed:false,agents:{codex:{path:path.join(f.base,'missing-agent.exe'),model:'changed-model',sandbox:'read-only'}}}));
  await f.service(); assert.equal((await waiter.done).code,0);
  const start = rows(f.home)[0]; assert.equal(start.model,'snapshot-model'); assert.equal(start.sandbox,'workspace-write'); assert.equal(start.managed,true);
});

test('角色文件消失时拒绝请求，不产生托管执行记录', async t => {
  const f = await fixture(t), role = path.join(f.repo, 'role.md'); fs.writeFileSync(role, '# 角色：测试角色');
  const waiter = f.launch(f.script, ['隔离任务','--role','role.md']);
  await until(() => fs.existsSync(path.join(f.home, 'managed')) && fs.readdirSync(path.join(f.home, 'managed')).some(s => s.endsWith('.request.json')));
  fs.unlinkSync(role); await f.service();
  const result = await waiter.done; assert.equal(result.code,0); assert.match(result.stdout,/没有接手（请求文件无效）/);
  assert.equal(rows(f.home)[0].managed,undefined);
});

test('认领和收回竞争：两种获胜顺序都只有一个执行所有者', async t => {
  const f = await fixture(t);
  for (const claimFirst of [true, false]) {
    const id = 'race-' + claimFirst, name = id, dir = path.join(f.home, 'managed'); fs.mkdirSync(dir, { recursive: true });
    const r = { v:1,id,at:Date.now(),script:f.script,node:process.execPath,repo:f.repo,name,args:{task:'隔离任务',extra:'',role:null,spec:null},settings:{model:null,effort:null,tier:null,sandbox:'workspace-write',path:f.agent},dispatcher:{host:'unknown',session:null},env:managedEnvironment(f.env) };
    let owners = 0;
    const pending = handoff(f.home, r, () => {}, { timeout: claimFirst ? 100 : 0, interval: 5 });
    const claim = () => { try { fs.renameSync(path.join(dir,id+'.request.json'),path.join(dir,id+'.claimed.json')); owners++; registryWriter(f.home)({event:'end',id,exit:0,at:Date.now(),minutes:0}); } catch(e) { assert.equal(e.code,'ENOENT'); } };
    claim(); const outcome = await pending; if ('reason' in outcome) owners++;
    assert.equal(owners,1); assert.equal('exit' in outcome,claimFirst);
  }
});

for (const mode of ['off','dead','legacy','dry']) test(`不满足托管条件 ${mode}：没有请求或托管输出`, async t => {
  const f = await fixture(t);
  if (mode === 'off') fs.writeFileSync(f.configFile, JSON.stringify({ ...json(f.configFile), managed:false }));
  if (mode === 'dead') fs.writeFileSync(path.join(f.home,'viewer.json'),JSON.stringify({pid:2147483647,acceptsManaged:true}));
  if (mode === 'legacy') fs.writeFileSync(path.join(f.home,'viewer.json'),JSON.stringify({pid:process.pid}));
  const result = await f.launch(f.script, ['隔离任务'], mode === 'dry' ? {CODEX_DRY_RUN:'1'} : {}).done;
  assert.equal(result.code,0,result.stderr); assert.doesNotMatch(result.stdout,/托管：/); assert.equal(fs.existsSync(path.join(f.home,'managed')),false);
  assert.equal(rows(f.home).length,mode==='dry'?0:4);
});

test('请求校验、环境白名单、完整行读取和启动清理', async t => {
  const f=await fixture(t),dir=path.join(f.home,'managed');fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'old.tmp'),'old');fs.utimesSync(path.join(dir,'old.tmp'),new Date(0),new Date(0));
  fs.writeFileSync(path.join(dir,'bad.request.json'),'{}');
  await f.service();
  assert.equal(fs.existsSync(path.join(dir,'old.tmp')),false);assert.equal(json(path.join(dir,'bad.rejected.json')).reason,'请求文件无效');
  assert.equal(validRequest({v:1}),false);
  assert.deepEqual(managedEnvironment({Path:'fake',NODE_OPTIONS:'injected',ELECTRON_RUN_AS_NODE:'1',UNRELATED:'no'}),{PATH:'fake'});
  const file=path.join(f.home,'runs.jsonl'),read=terminalReader(f.home,'half');
  fs.writeFileSync(file,'{"v":1,"event":"end","id":"half","exit":0}');assert.equal(read(),null);fs.appendFileSync(file,'\n');assert.equal(read().exit,0);
});

test('终止假派活方整棵进程树，执行者和假 agent 继续到 end', async t => {
  const f=await fixture(t,{gated:true});await f.service();
  const hostFile=path.join(f.base,'fake-host.mjs');
  fs.writeFileSync(hostFile,`import {spawn} from 'node:child_process';const child=spawn(process.execPath,[${JSON.stringify(f.script)},'隔离任务','--background'],{stdio:'inherit',windowsHide:true,shell:false});child.on('close',code=>process.exit(code));`);
  const host=f.launch(hostFile,[]);
  const started=await until(()=>rows(f.home).find(r=>r.event==='spawned'));
  await until(()=>fs.existsSync(path.join(f.base,'echo.json')));
  const executor=rows(f.home)[0];
  try {
    await killProcessTree(host.pid);
    assert.equal(alive(host.pid),false);assert.equal(alive(executor.pid),true);assert.equal(alive(started.agentPid),true);
  } finally {
    // 进程查询被操作系统拒绝时也让假执行者和等待者正常结束，再清理临时目录。
    fs.writeFileSync(path.join(f.base,'release-agent'),'');
    const end=await until(()=>rows(f.home).find(r=>r.event==='end'));assert.equal(end.exit,0);
    await host.done;
  }
  t.diagnostic('仅结束本测试假派活方的进程树：派活方与等待者退出；执行者、假 agent 存活；唯一 end.exit=0。');
});

test('关闭软件认领进程，托管任务仍正常完成', async t => {
  const f=await fixture(t,{duration:1800}),monitorFile=path.join(f.base,'fake-monitor.mjs');
  fs.writeFileSync(monitorFile,`import {createManaged} from ${JSON.stringify(new URL('../app/src/main/managed.mjs',import.meta.url).href)};import fs from 'node:fs';const service=await createManaged(${JSON.stringify(root)});service.start();fs.writeFileSync(${JSON.stringify(path.join(f.home,'viewer.json'))},JSON.stringify({pid:process.pid,acceptsManaged:true,suppressWatchWindow:true}));process.send('ready');process.on('message',()=>{service.close();fs.unlinkSync(${JSON.stringify(path.join(f.home,'viewer.json'))});process.disconnect();});`);
  const monitor=f.launch(monitorFile,[]);await new Promise(resolve=>monitor.once('message',resolve));
  const waiter=f.launch();await until(()=>fs.existsSync(path.join(f.base,'echo.json')));
  const [executor,agent]=rows(f.home);monitor.send('close');assert.equal((await monitor.done).code,0);
  assert.equal(alive(executor.pid),true);assert.equal(alive(agent.agentPid),true);
  assert.equal((await waiter.done).code,0);assert.equal(rows(f.home).at(-1).exit,0);
  t.diagnostic('向独立假监控进程发送 close，关闭认领服务并正常退出：执行者与假 agent 存活，等待者 exit=0，唯一 end.exit=0。');
});

for (const managed of [false, true]) test(`停止命令结束多层假进程，托管=${managed}`, async t => {
  const f = await fixture(t, { duration: 60000, tree: true });
  if (managed) await f.service();
  else fs.writeFileSync(f.configFile, JSON.stringify({ ...json(f.configFile), managed: false }));
  const name = '停止 中文 任务';
  const waiter = f.launch(f.script, ['隔离任务', '--name', name]);
  await until(() => fs.existsSync(path.join(f.base, 'descendant.json')));
  const [start, spawned] = rows(f.home), descendant = json(path.join(f.base, 'descendant.json')).pid;
  t.after(() => { for (const pid of [spawned.agentPid, descendant]) if (alive(pid)) process.kill(pid); });
  const result = await f.launch(f.script, ['--stop', name]).done;
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.equal(result.stdout.trim(), `停止：${name} 已停止，工作区里没提交的改动还在`);
  for (const pid of [start.pid, spawned.agentPid, descendant]) assert.equal(alive(pid), false, `假进程 ${pid} 已退出`);
  const finished = await waiter.done;
  if (managed) assert.equal(finished.code, 1);
  assert.deepEqual(rows(f.home).map(r => r.event), ['start','spawned','thread','interrupted']);
  assert.equal(rows(f.home).at(-1).signal, 'stopped-by-command');
  const again = await f.launch(f.script, ['--stop', name]).done;
  assert.equal(again.code, 0); assert.equal(again.stdout.trim(), `停止：${name}（已经结束）`);
});

for (const signal of ['SIGINT','SIGTERM','SIGBREAK','SIGHUP']) test(`信号 ${signal} 结束假 agent 及子孙进程`, async t => {
  const f = await fixture(t, { duration: 60000, tree: true });
  fs.writeFileSync(f.configFile, JSON.stringify({ ...json(f.configFile), managed: false }));
  // Windows 不支持从另一进程投递这些 POSIX 信号，用 IPC 在派发进程内触发同一处理器。
  const wrapper = path.join(f.base, 'signal-entry.mjs');
  fs.writeFileSync(wrapper, `process.on('message',s=>process.emit(s));await import(${JSON.stringify(pathToFileURL(f.script).href)});`);
  const child = f.launch(wrapper, ['隔离任务']);
  await until(() => fs.existsSync(path.join(f.base, 'descendant.json')));
  const spawned = rows(f.home).find(r => r.event === 'spawned'), descendant = json(path.join(f.base, 'descendant.json')).pid;
  t.after(() => { for (const pid of [spawned.agentPid, descendant]) if (alive(pid)) process.kill(pid); });
  child.send(signal);
  assert.equal((await child.done).code, 1);
  assert.equal(alive(spawned.agentPid), false); assert.equal(alive(descendant), false);
  assert.deepEqual(rows(f.home).map(r => r.event), ['start','spawned','thread','interrupted']);
  assert.equal(rows(f.home).at(-1).signal, signal);
});

test('016 受限终端无法查进程仍可等待托管回执，失效进程不接手',async t=>{
  const {acceptsManaged}=await import('../skills/codex-dispatch/lib/managed.mjs');
  const f=await fixture(t);
  for(const code of ['EPERM','EACCES','ESRCH']) {
    const mock=t.mock.method(process,'kill',()=>{throw Object.assign(Error(),{code});});
    try { assert.equal(acceptsManaged(f.home,true),code!=='ESRCH'); }
    finally { mock.mock.restore(); }
  }
});

test('015–017 Antigravity 托管评审不放宽权限，普通任务按设置复用',async t=>{
  const f=await fixture(t,{duration:5});
  const host='antigravity';
  executePlan(createPlan({env:f.env,host,skill:'codex-dispatch'}),{env:f.env});
  const script=path.join(f.base,'.gemini','config','skills','codex-dispatch','codex-task.mjs');
  const launch=(name,flags=[])=>f.launch(script,[name,'--name',name,...flags],{CLAUDECODE:'',ANTIGRAVITY_AGENT:'1',ANTIGRAVITY_CONVERSATION_ID:'example'});
  const waiter=launch('评审',['--review']);
  const request=json(await requestFrom(f));
  assert.deepEqual(request.dispatcher,{host,session:'example'});
  assert.equal(request.args.review,true);
  assert.ok(validRequest(request));
  assert.equal(validRequest({...request,settings:{...request.settings,sandbox:'workspace-write'}}),false);
  for (const fields of [{background:false},{newThread:false},{thread:'example'},{review:'true'}])
    assert.equal(validRequest({...request,args:{...request.args,...fields}}),false);
  const {errors}=await f.service();
  assert.equal((await waiter.done).code,0);
  const start=rows(f.home).find(r=>r.event==='start');
  assert.equal(start.review,true);assert.equal(start.managed,true);
  assert.equal(start.sandbox,'read-only');assert.equal(start.dispatcher.host,host);
  const dispatch=async(name,flags=[])=>{
    const result=await launch(name,flags).done;
    assert.equal(result.code,0,result.stderr);
    return rows(f.home).findLast(r=>r.event==='thread');
  };
  const first=await dispatch('实现');
  assert.equal(first.mode,'new');
  assert.equal((await dispatch('复用')).threadId,first.threadId);
  assert.equal((await dispatch('更改强度',['--effort','persistent'])).mode,'new');
  assert.equal((await dispatch('恢复')).threadId,first.threadId);
  assert.deepEqual(errors,[]);
});

test('014 托管执行比对合并配置、当前设置和历史，配置读取失败也保留提示',async t=>{
  const f=await fixture(t);
  const {errors}=await f.service();
  const configure=value=>fs.writeFileSync(path.join(f.base,'agent.json'),JSON.stringify(value));
  const dispatch=async(name,...args)=>{
    const result=await f.launch(f.script,[name,'--name',name,...args]).done;
    assert.equal(result.code,0,result.stderr);
    const all=rows(f.home), start=all.find(r=>r.event==='start'&&r.name===name);
    assert.equal(start.managed,true);
    const thread=all.findLast(r=>r.event==='thread' && r.id===start.id);
    return {...thread,progress:fs.readFileSync(start.progress,'utf8')};
  };
  const settings={model:'first'};
  configure({settings});
  const first=await dispatch('初次');
  for(const name of ['二次','三次']) assert.equal((await dispatch(name)).threadId,first.threadId);
  settings.model='second';settings.model_reasoning_effort='high';configure({settings});
  const next=await dispatch('换模型');
  assert.match(next.progress,/模型 first → second/);
  for(const name of ['高强度乙','高强度丙']) assert.equal((await dispatch(name)).threadId,next.threadId);
  const config=json(f.configFile);
  config.agents.codex.effort='max';fs.writeFileSync(f.configFile,JSON.stringify(config));
  assert.match((await dispatch('改配置')).progress,/推理强度 high → max/);
  const ro=await dispatch('读','--sandbox','read-only');
  const normal=await dispatch('恢复写入');
  assert.notEqual(ro.threadId,normal.threadId);
  assert.equal(normal.mode,'resume');
  configure({settings,live:{model:'manual'}});
  const changed=await dispatch('手动改模型');
  assert.match(changed.progress,/模型 manual → second/);
  configure({configFail:true});
  const fallback=await dispatch('配置不可用');
  assert.match(fallback.progress,/读不到 Codex 当前的配置/);
  assert.equal(fallback.threadId,changed.threadId);
  await dispatch('指定','--thread',changed.threadId);
  configure({settings});
  assert.equal((await dispatch('跳过指定')).threadId,normal.threadId);
  assert.deepEqual(errors,[]);
});
