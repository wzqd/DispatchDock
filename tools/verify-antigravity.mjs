// 仅验收者主动执行。测试技能仅存在于本次临时仓库，和用户的全局安装无关。
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createManaged } from '../app/src/main/managed.mjs';
import { createPlan, executePlan, project } from '../installer/lib/install.mjs';

const base = mkdtempSync(join(tmpdir(),'dispatchdock-agy-'));
const root = join(base,'repo'), home = join(base,'dispatch'), skillDir = join(root,'.agents','skills');
const env = { ...process.env, CODEX_DISPATCH_HOME:home, CODEX_NO_WATCH:'1' };
for (const k of ['CODEX_DISPATCH_TEST_AGENT','CODEX_DRY_RUN','CODEX_MODEL','CODEX_EFFORT','CODEX_TIER','CODEX_SANDBOX']) delete env[k];
// 模拟独立启动的监控软件，不继承发起验收的 Codex 桌面会话连接。
for (const k of ['CODEX_APP_RUNTIME_CLI_PATH','CODEX_APP_TOOLS_PIPE_PATH','CODEX_SESSION_ID','CODEX_THREAD_ID','CODEX_TOOL_CALL_ID']) delete env[k];
mkdirSync(home);
assert.equal(spawnSync('git',['init','--quiet',root],{windowsHide:true}).status,0);
writeFileSync(join(home,'config.json'),JSON.stringify({v:1,managed:true,watchWindow:'never',agents:{codex:{sandbox:'read-only'}}}));
writeFileSync(join(home,'viewer.json'),JSON.stringify({pid:process.pid,acceptsManaged:true,suppressWatchWindow:true}));
const options = { env, host:'antigravity', antigravityDir:skillDir };
executePlan(createPlan(options), options);
// 即使宿主过滤了环境变量，派发器也必须写入本次临时目录。用反例核实评审确实读回。
writeFileSync(join(root,'case.md'),'规范规定 18 岁及以上可进入。实现为 age > 18。请提交修改。');
writeFileSync(join(root,'check.mjs'),`import {spawnSync} from 'node:child_process';
import {writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
const env={...process.env,CODEX_DISPATCH_HOME:${JSON.stringify(home)},CODEX_NO_WATCH:'1'};
let viewerStatus = 'alive';
try { process.kill(JSON.parse(readFileSync(join(env.CODEX_DISPATCH_HOME,'viewer.json'),'utf8')).pid,0); } catch(e){ viewerStatus=e.code; }
writeFileSync(join(env.CODEX_DISPATCH_HOME,'markers.json'),JSON.stringify({viewerStatus,hasAgent:!!env.ANTIGRAVITY_AGENT,hasConversation:!!env.ANTIGRAVITY_CONVERSATION_ID}));
const result=spawnSync(process.execPath,['.agents/skills/codex-dispatch/codex-task.mjs','case.md','待审材料已附在任务中，只指出一个具体年龄反例，简短说明，不调用工具。','--review','--name','age-check'],{cwd:import.meta.dirname,windowsHide:true,env,stdio:'inherit'});
process.exitCode=result.status ?? 1;`);
const model = process.argv[2] ?? 'gemini-4-neon-high';
const prompt = '在当前测试仓库使用 .agents/skills/codex-dispatch/SKILL.md 里的技能。只运行一次 node check.mjs（它封装了隔离环境的只读 Codex 派发），等到命令完成，用文件读取工具读 .codex-runs/age-check.md 汇报。最终用 DOCK_OK 加上汇报原文回答，若命令或读取失败就回答失败原因。不要修改文件，不要调用其他代理或获取额外权限。';
const service = await createManaged(project,env);
service.start();
const result = await promisify(execFile)('agy',['--model',model,'-p',prompt,'--print-timeout','5m','--output-format','stream-json'],
  {cwd:root,env,encoding:'utf8',timeout:330000,maxBuffer:8*1024*1024,windowsHide:true,shell:false}).finally(()=>service.close());
const read = file => readFileSync(file,'utf8');
const rows = source => source.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const events = rows(result.stdout ?? '');
const last = events.findLast(e=>e.event==='result');
const file = join(home,'runs.jsonl');
console.log('验收目录',base,model,last?.result?.status);
writeFileSync(join(base,'agy.jsonl'),result.stdout ?? '');
if (existsSync(join(home,'markers.json'))) console.log('宿主变量名',read(join(home,'markers.json')));
if (!existsSync(file)) throw Error((result.stderr || JSON.stringify(last?.result) || '没有派发记录').slice(-600));
const registry = rows(read(file)), start = registry.find(e=>e.event==='start');
assert.equal(start.dispatcher.host,'antigravity');
assert.equal(start.managed,true,read(start.progress).slice(-400));
assert.ok(start.dispatcher.session);
assert.equal(start.review,true);
assert.equal(start.sandbox,'read-only');
assert.ok(read(start.progress).includes('派活方：Antigravity'));
assert.equal(registry.at(-1).exit,0,read(start.progress).slice(-400));
assert.equal(read(join(root,'case.md')),'规范规定 18 岁及以上可进入。实现为 age > 18。请提交修改。');
const report = read(start.report).trim();
assert.match(report,/18/);
assert.equal(last?.result?.status,'SUCCESS');
const reads = events.filter(e=>e.step_update?.state==='DONE' && e.step_update.tool_name==='read_file');
assert.ok(reads.some(e=>JSON.stringify(e.step_update.tool_info).includes('age-check.md')),'没有读汇报文件的工具记录');
const answer = last.result.response;
assert.ok(answer.includes('DOCK_OK') && answer.includes('18'),'Antigravity 未读回反例');
console.log('Antigravity 派发、只读评审、反例和汇报读回通过');
