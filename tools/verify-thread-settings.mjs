// 仅验收时主动运行。临时仓库和测试对话保留供复核，不操作已有任务、配置或对话。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codex } from '../skills/codex-dispatch/adapters/codex.mjs';
import { connect } from '../skills/codex-dispatch/adapters/app-server.mjs';

const base = mkdtempSync(join(tmpdir(),'dispatchdock-014-'));
const root = join(base,'repo'), home = join(base,'dispatch');
mkdirSync(home);
assert.equal(spawnSync('git',['init','--quiet',root],{windowsHide:true}).status,0);
const env = { ...process.env, CODEX_DISPATCH_HOME:home, CODEX_NO_WATCH:'1' };
for (const k of ['CODEX_DISPATCH_TEST_AGENT','CODEX_DRY_RUN','CODEX_MODEL','CODEX_EFFORT','CODEX_TIER','CODEX_SANDBOX']) delete env[k];
writeFileSync(join(home,'config.json'),JSON.stringify({v:1,managed:false,watchWindow:'never',agents:{codex:{sandbox:'read-only'}}}));
const entry = fileURLToPath(new URL('../skills/codex-dispatch/codex-task.mjs',import.meta.url));
const {launcher} = codex.detect({env});
async function inspect(method,params) {
  const server = await connect({launcher,env,root});
  try { return await server.call(method, params); } finally { await server.close(); }
}
const {config} = await inspect('config/read',{cwd:root,includeLayers:false});
console.log('Codex 合并配置',config.model,config.model_reasoning_effort,config.service_tier);
assert.ok(config.model && config.model !== 'gpt-6.2-astra','验收需要已配置与对照模型不同的默认模型');
const evidence = [];
async function dispatch(...flags) {
  const name = 'verify-' + (evidence.length + 1), start = Date.now();
  const result = spawnSync(process.execPath,[entry,'只回复 OK，不调用工具、不改文件','--name',name,...flags],
    {cwd:root,env,windowsHide:true,encoding:'utf8',timeout:300000});
  const elapsed = Date.now() - start;
  if (result.error) throw Error('验收观察已超时或启动失败，请在桌面版检查本次测试轮次');
  if (result.status) throw Error(result.stdout + result.stderr);
  const rows = readFileSync(join(home,'runs.jsonl'),'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const task = rows.find(e=>e.event==='start' && e.name===name);
  const row = rows.findLast(e=>e.event==='thread' && e.id===task.id);
  assert.equal(row.runner,'desktop');
  assert.equal(readFileSync(task.report,'utf8').trim(),'OK');
  const {thread} = await inspect('thread/read',{threadId:row.threadId});
  const {model,reasoningEffort,serviceTier,sandbox} = thread;
  evidence.push({row,elapsed,model,reasoningEffort,serviceTier,sandbox});
  writeFileSync(join(base,'evidence.json'),JSON.stringify(evidence,null,2));
  console.log(name,row.mode,model,reasoningEffort,serviceTier,sandbox,elapsed+'ms');
  return {...row,model,reasoningEffort,progress:readFileSync(task.progress,'utf8')};
}
const first = await dispatch();
assert.equal(first.mode,'new');
assert.equal(first.model,config.model);
assert.equal((await dispatch()).threadId,first.threadId);
const other = await dispatch('--model','gpt-6.2-astra');
assert.notEqual(other.threadId,first.threadId);
assert.equal(other.model,'gpt-6.2-astra');
assert.ok(other.progress.includes('模型 '+config.model+' → gpt-6.2-astra'));
assert.equal((await dispatch()).threadId,first.threadId);
const last = await dispatch('--effort','persistent','--new-thread');
assert.equal(last.mode,'new');
assert.equal(last.reasoningEffort,'persistent');
console.log('014 五项通过，证据目录',base);
