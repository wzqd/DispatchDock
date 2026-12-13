import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, copyFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createManaged } from '../app/src/main/managed.mjs';
import { project, createPlan, executePlan } from '../installer/lib/install.mjs';
import { sendMessage, readMessage, connection } from '../skills/codex-dispatch/lib/project.mjs';

const exec=promisify(execFile);
const read=file=>readFileSync(file,'utf8');
async function fixture(t,{linked=true}={}) {
  const base=mkdtempSync(join(tmpdir(),'dock-018-')),repo=join(base,'样例 仓库'),home=join(base,'隔离的配置');
  mkdirSync(home);
  assert.equal(spawnSync('git',['init','-q',repo],{windowsHide:true}).status,0);
  const env={...process.env,HOME:base,USERPROFILE:base,APPDATA:join(base,'appdata'),CODEX_HOME:join(base,'fake-home'),
    CODEX_DISPATCH_HOME:home,CODEX_DISPATCH_TEST_AGENT:join(base,'fake.cjs'),CODEX_NO_WATCH:'1'};
  for(const key of ['CODEX_DRY_RUN','CODEX_MODEL','CODEX_TIER','CODEX_EFFORT','CODEX_SANDBOX','CLAUDECODE']) delete env[key];
  copyFileSync(join(project,'tests/fixtures/app-server.txt'),env.CODEX_DISPATCH_TEST_AGENT);
  const config=(sandbox='workspace-write',managed=true)=>writeFileSync(join(home,'config.json'),JSON.stringify({v:1,managed,agents:{codex:{sandbox,model:'from-monitor'}}}));
  config();
  executePlan(createPlan({env,host:'antigravity'}),{env});
  const entry=join(base,'.gemini/config/skills/codex-dispatch/codex-task.mjs');
  const preload=join(base,'denied.mjs');
  writeFileSync(preload,`import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const read=fs.readFileSync;
fs.readFileSync=(file,...args)=>{if(String(file).startsWith(process.env.CODEX_DISPATCH_HOME))throw Object.assign(Error('denied'),{code:'EPERM'});return read(file,...args)};
syncBuiltinESMExports();`);
  const errors=[];
  const service=await createManaged(project,env,e=>errors.push(e),base);
  service.start();
  t.after(()=>{
    service.close();
    assert.equal(dirname(base),resolve(tmpdir()));
    rmSync(base,{recursive:true,force:true,maxRetries:8,retryDelay:100});
    assert.deepEqual(errors,[]);
  });
  if(linked) service.project.connect(repo);
  const run=async(...args)=>{
    const childEnv={...env,ANTIGRAVITY_AGENT:'1',ANTIGRAVITY_CONVERSATION_ID:'fake-session',CODEX_MODEL:'not-from-client'};
    try {const r=await exec(process.execPath,['--import',pathToFileURL(preload).href,entry,...args],{cwd:repo,env:childEnv,windowsHide:true,timeout:18000});return {code:0,out:r.stdout};}
    catch(e){return {code:e.code,out:e.stdout+e.stderr};}
  };
  const rows=()=>existsSync(join(home,'runs.jsonl'))?read(join(home,'runs.jsonl')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse):[];
  return {base,repo,home,env,run,config,service,rows};
}

test('018 受限终端未连接时拒绝默认写入，连接后检查、配置、派发、等待和断开',async t=>{
  const f=await fixture(t,{linked:false});
  for (const args of [['--config'],['样例任务','--host','antigravity']]) {
    const r=await f.run(...args);assert.equal(r.code,2,r.out);assert.match(r.out,/EPERM.*未派发/);assert.doesNotMatch(r.out,/workspace-write/);
  }
  assert.equal(f.rows().length,0);assert.equal(existsSync(join(f.repo,'.codex-runs')),false);
  assert.throws(()=>f.service.project.connect(f.base),/Git/);
  const subdir=join(f.repo,'项目子目录');
  mkdirSync(subdir);
  assert.throws(()=>f.service.project.connect(subdir),/根目录/);
  assert.throws(()=>f.service.project.connect(join(f.repo,'.git')),/根目录/);
  assert.ok(!connection(subdir));
  f.service.project.connect(f.repo);
  assert.ok(!f.service.project.status().contact);
  assert.match((await f.run('--check')).out,/通信成功/);
  assert.ok(f.service.project.status().contact);
  const view=await f.run('--config');
  assert.equal(view.code,0,view.out);assert.match(view.out,/from-monitor/);assert.ok(!view.out.includes(f.home));
  const r=await f.run('按计划测试','--host','antigravity','--name','one','--background');
  assert.equal(r.code,0,r.out);assert.match(r.out,/项目连接/);assert.match(r.out,/exit=0 report=/);
  const start=f.rows().find(row=>row.event==='start');
  assert.equal(start.managed,true);assert.equal(start.model,'from-monitor');
  assert.deepEqual(start.dispatcher,{host:'antigravity',session:null});
  assert.equal(read(start.report),'按计划测试');
  assert.equal((await f.run('--wait','one')).code,0);
  assert.match((await f.run('--stop','one')).out,/已经结束/);
  assert.equal(f.rows().filter(row=>row.event==='start').length,1);
  assert.ok(f.service.project.status().lastTask);
  f.service.project.connect(null);
  assert.ok(!connection(f.repo));
  assert.equal((await f.run('--check')).code,2);
});

test('018 桌面端拒绝权限扩大、目录越界、配置写回、指定旧对话和禁用托管',async t=>{
  const f=await fixture(t);f.config('read-only');
  for (const args of [['任务','--sandbox','workspace-write'],['任务','--sandbox','danger-full-access'],['--config','model=other'],
      ['任务','--role','../role.md'],['../private.md','--review'],['任务','--thread',randomUUID()]]) {
    const r=await f.run(...args);assert.equal(r.code,2,r.out);
  }
  assert.equal(f.rows().length,0);
  const review=await f.run('评审','--review','--name','safe');
  assert.equal(review.code,0,review.out);
  assert.equal(f.rows()[0].sandbox,'read-only');assert.equal(f.rows()[0].review,true);
  f.config('workspace-write',false);
  assert.match((await f.run('禁止启动')).out,/开启托管/);
  assert.equal(f.rows().filter(r=>r.event==='start').length,1);
});

test('018 新会话丢弃旧请求，重复消息只派一次，不接受客户端程序、路径或环境',async t=>{
  const f=await fixture(t);
  const {dir,key}=connection(f.repo);
  const base=join(dir,randomUUID());
  const msg={v:1,key,at:Date.now(),args:['测试去重','--background','--name','once'],repo:f.home,node:'untrusted',script:'untrusted',env:{CODEX_MODEL:'untrusted'}};
  sendMessage(base+'.request.json',msg);
  f.service.project.connect(f.repo);
  f.service.scan();assert.equal(f.rows().length,0);
  msg.key=connection(f.repo).key;
  sendMessage(base+'.request.json',msg);
  f.service.scan();
  sendMessage(base+'.request.json',msg);
  f.service.scan();
  for(let i=0;i<120;i++){if(readMessage(base+'.reply.json').exit===0)break;await delay(100);}
  assert.equal(readMessage(base+'.reply.json').exit,0);
  const starts=f.rows().filter(r=>r.event==='start');
  assert.equal(starts.length,1);assert.equal(starts[0].model,'from-monitor');
  assert.ok(!readdirSync(dir).some(file=>file.endsWith('.request.json')));
});

test('018 拒绝把项目记录目录重定向到项目外',async t=>{
  const f=await fixture(t,{linked:false});
  symlinkSync(f.home,join(f.repo,'.codex-runs'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>f.service.project.connect(f.repo),/普通目录/);
  assert.equal(existsSync(join(f.home,'antigravity')),false);
});

test('018 结束前断开，重启后可以按记录名等待和停止，且不重复启动',async t=>{
  const f=await fixture(t);
  writeFileSync(join(f.base,'agent.json'),JSON.stringify({gated:true}));
  const task=f.run('测试停止','--background','--name','slow');
  let next;
  try {
    for(let i=0;i<100 && !existsSync(join(f.base,'echo.json'));i++) await delay(100);
    assert.ok(existsSync(join(f.base,'echo.json')));
    f.service.close();
    const closed=await task;
    assert.equal(closed.code,2,closed.out);
    assert.match(closed.out,/不要重复派发/);
    next=await createManaged(project,f.env,e=>assert.fail(e),f.base);
    next.start();
    assert.ok(connection(f.repo));
    const wait=f.run('--wait','slow');
    const stop=await f.run('--stop','slow');
    assert.equal(stop.code,0,stop.out);
    const ended=await wait;
    assert.equal(ended.code,1,ended.out);
    assert.equal(f.rows().filter(r=>r.event==='start').length,1);
    assert.equal(f.rows().at(-1).event,'interrupted');
    const other=join(f.base,'第二个项目');
    assert.equal(spawnSync('git',['init','-q',other],{windowsHide:true}).status,0);
    next.project.connect(other);
    assert.ok(!connection(f.repo));assert.ok(connection(other));
    assert.equal((await f.run('--check')).code,2);
  } finally {
    writeFileSync(join(f.base,'release-agent'),'');
    next?.close();
  }
});

test('018 配置要求只读时核对 Codex 返回的实际权限',async t=>{
  const f=await fixture(t);f.config('read-only');
  writeFileSync(join(f.base,'agent.json'),JSON.stringify({unsafe:true}));
  const result=await f.run('检查文档','--background','--name','restricted');
  assert.equal(result.code,1,result.out);
  assert.ok(!existsSync(join(f.base,'echo.json')));
});

test('018 普通任务复用本项目已核对的对话，跳过其他派活方，配置不明时新开',async t=>{
  const f=await fixture(t);
  const dispatch=async()=>{
    const result=await f.run('普通任务','--background');
    assert.equal(result.code,0,result.out);
    return f.rows().findLast(row=>row.event==='thread');
  };
  const first=await dispatch();
  assert.equal(first.mode,'new');
  const second=await dispatch();
  assert.equal(second.mode,'resume');
  assert.equal(second.threadId,first.threadId);
  const other=f.rows().map(row=>row.id?.startsWith('agy-')?{...row,id:row.id.slice(4)}:row);
  writeFileSync(join(f.home,'runs.jsonl'),other.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const fresh=await dispatch();
  assert.equal(fresh.mode,'new');
  assert.notEqual(fresh.threadId,first.threadId);
  writeFileSync(join(f.base,'agent.json'),JSON.stringify({configFail:true}));
  assert.equal((await dispatch()).mode,'new');
});
