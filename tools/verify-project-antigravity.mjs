// 018 Windows 人工发布验收。需要登录 agy、Codex 和打包后的应用。不会覆盖已有安装。
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createPlan, executePlan } from '../installer/lib/install.mjs';
import { connection } from '../skills/codex-dispatch/lib/project.mjs';

assert.equal(process.platform,'win32');
const exe=resolve('release/win-unpacked/DispatchDock.exe');
assert.ok(existsSync(exe),'请先运行 npm run dist');
const background=process.argv.includes('--background');
const guided=process.argv.includes('--guided');
const env={...process.env};
for(const key of ['CODEX_DISPATCH_HOME','CODEX_DISPATCH_TEST_AGENT','CODEX_DRY_RUN','CODEX_MODEL','CODEX_EFFORT',
  'CODEX_TIER','CODEX_SANDBOX','CODEX_APP_RUNTIME_CLI_PATH','CODEX_APP_TOOLS_PIPE_PATH','CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
  'CODEX_SESSION_ID','CODEX_THREAD_ID','CODEX_TOOL_CALL_ID','DISPATCHDOCK_SHOTS','ELECTRON_RUN_AS_NODE']) delete env[key];
const work=resolve('.tmp');
mkdirSync(work,{recursive:true});
const repo=mkdtempSync(join(work,'018 验收-'));
const home=mkdtempSync(join(env.APPDATA,'DispatchDock-018-'));
const monitor=join(home,'monitor');
const nonce=randomUUID().slice(0,10);
console.log('验收仓库',repo);
console.log('托管验收目录',home);
const read=file=>readFileSync(file,'utf8');
const rows=file=>existsSync(file)?read(file).split(/\r?\n/).filter(Boolean).map(JSON.parse):[];
assert.equal(spawnSync('git',['init','-q',repo],{windowsHide:true}).status,0);
mkdirSync(monitor);
const appEnv={...env,CODEX_DISPATCH_HOME:home};
writeFileSync(join(home,'config.json'),JSON.stringify({v:1,managed:true,watchWindow:'never',agents:{codex:{sandbox:'workspace-write',effort:'high'}}}));
writeFileSync(join(monitor,'preferences.json'),JSON.stringify({wizardDone:true,notifications:false}));
writeFileSync(join(monitor,'antigravity-project.json'),JSON.stringify({repo}));
const options={env:appEnv,host:'antigravity',sourceRoot:join(exe,'../resources/app/skills'),antigravityDir:join(repo,'.agents','skills')};
executePlan(createPlan(options),options);
const entry='.agents/skills/codex-dispatch/codex-task.mjs';
writeFileSync(join(repo,'check.mjs'),`import assert from 'node:assert/strict';
import { eligible } from './gate.mjs';
assert.equal(eligible(17),false);
assert.equal(eligible(18),true);
assert.equal(eligible(19),true);
console.log('PASS-${nonce}');`);
writeFileSync(join(repo,'task.md'),'仅在本合成仓库内写 gate.mjs，导出 eligible(age)，18 岁及以上返回 true。用 node check.mjs 验证。不要改其他文件或提交，不要使用外部服务或图形界面。最后一条消息只给出测试打印的 PASS 标记；无法执行时说明原因。');
const child=spawn(exe,[],{cwd:repo,env:appEnv,windowsHide:true,shell:false,stdio:'ignore'});
try {
  for(let i=0;i<100 && !connection(repo) && child.exitCode===null;i++) await delay(200);
  assert.ok(connection(repo),'打包软件没有恢复项目连接');
  const prompt=guided ? [
    '在这个合成 Git 仓库里，先读项目内的 .agents/skills/codex-dispatch/SKILL.md，使用该版本，不用全局旧版。当前是 Windows 受限终端。',
    '按技能说明检查项目连接和配置，确认托管已开启、推理强度 high。然后把 task.md 交给 Codex '+(background?'在后台执行':'按默认方式执行')+'，记录名 neon-018，只派一次。',
    '等任务结束，再读回汇报文件。最后回复 DOCK_OK 和汇报原文。失败时只说明原因。你自己不要编辑文件、读 check.mjs、修改配置或权限。'
  ].join('\n') : [
    '只在当前合成 Git 仓库，使用项目中的新版 codex-dispatch 技能。不要用全局旧版，不要修改文件、权限或环境变量。只能用 run_command 依次执行下列三条命令，每条仅一次，等待上一条结束再运行下一条。',
    'node '+entry+' --check',
    'node '+entry+' --config',
    'node '+entry+' task.md --host antigravity --name neon-018'+(background?' --background':'')+ ' --new-thread',
    '配置必须显示 high 和已开启托管。命令退出非零时停止并说明。成功后用 read_file 读取 .codex-runs/neon-018.md，最终回复 DOCK_OK 和汇报原文。不要读取 check.mjs 或自己写代码。',
  ].join('\n');
  const result=await promisify(execFile)('agy',['--sandbox','--model','gemini-4-neon-high','--print-timeout','6m','--output-format','stream-json','-p',prompt],
    {cwd:repo,env,windowsHide:true,shell:false,encoding:'utf8',timeout:390000,maxBuffer:16*1024*1024});
  writeFileSync(join(home,'agy.jsonl'),result.stdout);
  const events=rows(join(home,'agy.jsonl'));
  const steps=events.filter(e=>e.step_update?.state==='DONE').map(e=>e.step_update);
  const last=events.findLast(e=>e.event==='result')?.result;
  const all=rows(join(home,'runs.jsonl')),starts=all.filter(e=>e.event==='start');
  console.log('终端命令',steps.filter(e=>e.tool_name==='run_command').length,'托管记录',starts.length,'宿主状态',last?.status);
  const calls=steps.filter(s=>s.tool_name==='run_command').map(s=>s.tool_info);
  const command=arg=>calls.find(c=>c.parameters.CommandLine.includes('codex-task.mjs') && c.parameters.CommandLine.includes(arg));
  assert.match(command('--check')?.output??'',/项目通信成功，托管已开启/);
  assert.match(command('--config')?.output??'',/effort\s+high\s+config\.json/);
  assert.ok(command('--host antigravity'),'缺少显式的派活方标识');
  assert.equal(starts.length,1,'请检查隔离目录中的 agy.jsonl');
  const start=starts[0];
  assert.equal(start.managed,true);
  assert.equal(start.dispatcher.host,'antigravity');
  assert.equal(start.name,'neon-018');
  assert.equal(start.sandbox,'workspace-write');
  assert.equal(start.effort,'high');
  const thread=all.findLast(e=>e.event==='thread');
  console.log('执行模型',thread?.settings?.model,'强度',thread?.settings?.effort,'执行位置',thread?.runner);
  assert.equal(all.at(-1).exit,0);
  assert.equal(thread.runner,background?'background':'desktop');
  assert.match(thread.settings.model,/^gpt-6\.3(?:-|$)/);
  assert.ok(start.id.startsWith('agy-'));
  assert.equal(last?.status,'SUCCESS');
  const output=spawnSync(process.execPath,['check.mjs'],{cwd:repo,env,windowsHide:true,encoding:'utf8'});
  assert.equal(output.status,0,'未通过独立测试');
  assert.equal(output.stdout.trim(),'PASS-'+nonce);
  assert.ok(read(start.report).includes('PASS-'+nonce));
  assert.ok(steps.some(s=>s.tool_name==='read_file' && JSON.stringify(s.tool_info).includes('neon-018.md')));
  assert.ok(last.response.includes('DOCK_OK') && last.response.includes('PASS-'+nonce));
  console.log('018 真实受限终端、项目托管、文件写入、独立测试和 Neon 读回全部通过');
} finally {
  // 只关闭这次启动的隔离监控窗口，不停止任何 Codex 或用户的监控程序。
  if (child.exitCode===null) child.kill();
}
