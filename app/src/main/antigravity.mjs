import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, realpathSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, isAbsolute, relative, resolve, sep } from 'node:path';

// 项目里的文件只传任务参数。程序、环境、项目和配置均由桌面端决定。
export async function projectService({ root, load, home, env, data, onError }) {
  const lib = name => load('skills/codex-dispatch/lib/'+name+'.mjs');
  const [channel, options, config, records, progress, common, wait, stop, processes] =
    await Promise.all(['project','options','config','records','progress','managed','wait','stop','process'].map(lib));
  const { checkedDir, readMessage, sendMessage, removeMessage, lifetime } = channel;
  const owned = data && join(data,'antigravity-project.json');
  const registry = join(home,'runs.jsonl');
  let active, issue;
  const idPattern = /^([a-f0-9-]{36})\.request\.json$/;
  const status = () => active ? {repo:active.repo, contact:active.contact, lastTask:active.lastTask, error:issue} : {error:issue};

  function close() {
    const old=active;
    active=null;
    if (old) {
      try {
        const file=join(checkedDir(old.repo),'active.json');
        if (readMessage(file).key===old.key) removeMessage(file);
      } catch(e) { if(e.code!=='ENOENT') onError(e); }
    }
  }
  function heartbeat(link) {
    link.at=Date.now();
    sendMessage(join(checkedDir(link.repo),'active.json'),{v:1,key:link.key,at:link.at});
  }
  function connect(folder, remember=true) {
    if (!folder) {
      if (owned) removeMessage(owned);
      close();issue=undefined;
      return status();
    }
    const repo=realpathSync(folder);
    if (!remember && folder!==repo) throw Error('项目实际路径已变更，请重新连接');
    // 询问 Git 到根目录的层数，不比较可能使用短文件名或不同编码的绝对路径。
    const git=spawnSync('git',['-C',repo,'rev-parse','--is-inside-work-tree','--show-cdup'],
      {env,windowsHide:true,shell:false,timeout:6000,encoding:'utf8'});
    if (git.error) throw Error('无法运行 Git（'+git.error.code+'），请检查 Git 安装');
    if (git.status!==0 || git.stdout.trim()!=='true') throw Error('请选择已有 Git 仓库的根目录（Git '+git.status+'）');
    const link={repo,dir:checkedDir(repo,true),key:randomUUID(),seen:new Set(),pending:new Map()};
    heartbeat(link);
    if(remember && owned) sendMessage(owned,{repo});
    close();active=link;issue=undefined;
    return status();
  }
  if (owned) {
    let saved;
    try { saved=readMessage(owned); } catch(e) { if(e.code!=='ENOENT') issue='无法读取项目连接，请重新选择 Git 仓库'; }
    if (typeof saved?.repo==='string' && isAbsolute(saved.repo)) {
      try { connect(saved.repo,false); } catch { issue='无法重新连接项目，请重新选择 Git 仓库'; }
    }
  }

  function inside(repo,file) {
    const rel=relative(repo,file);
    return !!rel && !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
  }
  function checkDocument(repo,file) {
    // 一行任务文字通常不是路径；存在的文件和角色文档必须属于当前项目。
    const target=resolve(repo,file);
    if (!inside(repo,target)) throw Error('项目连接只能使用仓库内的文件');
    let info;
    try { info=lstatSync(target); } catch(e) {
      if (['ENOENT','ENOTDIR','ENAMETOOLONG','EINVAL'].includes(e.code)) return;
      throw e;
    }
    if (!inside(repo,realpathSync(target)) || info.isSymbolicLink() || (info.isFile() && info.nlink!==1))
      throw Error('项目连接不支持外部文件或链接');
  }
  function reply(link,base,msg) {
    if (active===link && checkedDir(link.repo)===link.dir) sendMessage(base+'.reply.json',{key:link.key,...msg});
  }
  function subscribe(link,base,id,name,started) {
    const item={name,started,deadline:Date.now()+30000};
    item.terminal=common.terminalReader(home,id,start=>{item.started=true;item.pid=start.pid;});
    link.pending.set(base,item);
    reply(link,base,{name});
  }

  function dispatch(link, base, args) {
    const {repo}=link;
    const parsed=options.parseArgs(args), {opts}=parsed;
    if (opts.thread || opts.host && opts.host!=='antigravity') throw Error('项目托管不能指定其他派活方或已有对话');
    const state=config.loadConfig(home,opts,env);
    if (state.reason || !state.config.managed) throw Error('请检查 DispatchDock 的配置并开启托管');
    const policy=config.resolveSettings(state.config,{},env).settings.sandbox;
    const {settings}=state;
    if (!['read-only','workspace-write'].includes(settings.sandbox) ||
      policy==='read-only' && settings.sandbox!=='read-only') throw Error('任务权限超出项目托管范围');
    checkDocument(repo,parsed.task);
    if (opts.role) checkDocument(repo,/[\\/.]/.test(opts.role) ? opts.role : 'docs/roles/'+opts.role+'.md');
    const details=options.taskDetails(repo,parsed);
    checkedDir(repo);
    const at=Date.now(),id='agy-'+randomUUID();
    const paths=records.recordPaths(repo,details.name,progress.progressHeader(details.title,details.role?.name,at));
    // 不覆盖项目预置的文件、符号链接或硬链接。
    for(const file of [paths.raw,paths.events]) writeFileSync(file,'',{flag:'wx',mode:0o600});
    try { lstatSync(paths.report); throw Error('汇报文件已存在，请换一个记录名'); }
    catch(e) { if (e.code!=='ENOENT') throw e; }
    const script=join(root,'skills','codex-dispatch','codex-task.mjs');
    const request={v:1,id,at,app:'DispatchDock',repo,node:process.execPath,script,name:paths.name,
      args:{ task:parsed.task,extra:parsed.extra,spec:details.spec,role:opts.role??null,thread:null,
        newThread:!!opts.newThread,background:!!opts.background,review:!!opts.review,
        overrides:common.overrideKeys.filter(k=>state.sources[k]!=='内置默认' && state.sources[k]!=='config.json') },
      settings,dispatcher:{host:'antigravity',session:null},env:{}};
    if (!common.validRequest(request)) throw Error('托管请求格式错误');
    const claimed=join(home,'managed',id+'.claimed.json');
    writeFileSync(claimed,JSON.stringify(request),{flag:'wx',mode:0o600});
    const child=spawn(process.execPath,[script,'--run-request',claimed],{cwd:repo,windowsHide:true,detached:true,
      shell:false,stdio:'ignore',env:{...env,ELECTRON_RUN_AS_NODE:'1',CODEX_DISPATCH_HOME:home}});
    child.once('error',()=>{const item=link.pending.get(base); if(item)item.failed=true;});
    child.unref();
    subscribe(link,base,id,paths.name,false);
  }

  async function handle(link,base,args) {
    const {repo}=link;
    const state=config.loadConfig(home,{},env);
    if (state.reason) throw Error('DispatchDock 无法读取配置，请检查设置页');
    if (['--config','--check'].includes(args[0])) {
      if (args.length!==1) throw Error('项目连接只允许查看配置，请在 DispatchDock 设置页修改');
      const managed=state.config.managed===true;
      const lines=['Antigravity 项目通信成功，托管'+(managed?'已开启':'未开启，请在设置页开启')];
      if(args[0]==='--config') for(const k of common.overrideKeys)
        lines.push(k+'  '+(state.settings[k]??'跟随 Codex')+'  '+state.sources[k]);
      return reply(link,base,{exit:managed?0:2,text:lines.join('\n')});
    }
    if (['--wait','--stop'].includes(args[0])) {
      if (args.length>2 || args[0]==='--stop' && !args[1]) throw Error('请核对记录名');
      const start=wait.findStart(registry,repo,args[1]);
      if(!/^agy-[a-f0-9-]{36}$/.test(start?.id) || start.dispatcher?.host!=='antigravity' || !start.managed)
        throw Error('当前项目没有对应的 Antigravity 托管记录');
      if(args[0]==='--stop') {
        const output=[];
        const exit=await stop.stopTask(home,repo,start.name,{log:t=>output.push(t)});
        return reply(link,base,{exit,text:output.join('\n')});
      }
      return subscribe(link,base,start.id,start.name,true);
    }
    dispatch(link,base,args);
  }

  function scan() {
    const link=active;
    if (!link) return;
    const now=Date.now();
    try {
      if (checkedDir(link.repo)!==link.dir) throw Error('项目目录已变更');
      if (now-link.at>3000) {
        if (readMessage(join(link.dir,'active.json')).key!==link.key)
          throw Error('项目连接已被替换');
        heartbeat(link);
      }
      for(const file of readdirSync(link.dir)) {
        const match=file.match(idPattern);
        if (!match) continue;
        const base=join(link.dir,match[1]), claim=base+'.claimed.json';
        try { renameSync(join(link.dir,file),claim); } catch { continue; }
        try {
          const m=readMessage(claim);
          if (m.v!==1 || m.key!==link.key || !Number.isFinite(m.at) || Math.abs(now-m.at)>lifetime || link.seen.has(base)) continue;
          link.seen.add(base);
          if (!Array.isArray(m.args) || !m.args.length || !m.args.every(a=>typeof a==='string' && !a.includes('\0'))) {
            reply(link,base,{error:'无效的项目参数'}); continue;
          }
          handle(link,base,m.args).then(()=>{link.contact=now;}).catch(e=>{
            try { reply(link,base,{error:e.code?'项目操作失败（'+e.code+'）':e.message}); } catch(err) { onError(err); }
          });
        } catch(e) { onError(e); } finally { removeMessage(claim); }
      }
      for(const [base,item] of link.pending) {
        const ended=item.terminal();
        if (!ended && item.pid && !processes.pidAlive(item.pid)) {
          item.lostAt??=now;
          if (now-item.lostAt>=3000) {
            link.pending.delete(base);
            reply(link,base,{error:'执行进程已退出，未收到结束记录，请查看任务列表。'});
            continue;
          }
        }
        if(ended || item.failed || (!item.started && now>=item.deadline)) {
          link.pending.delete(base);
          if (ended) {
            link.lastTask=now;
            reply(link,base,{name:item.name,exit:ended.event==='end'?ended.exit??1:1});
          } else reply(link,base,{error:'没有收到执行者的启动记录，请先核对任务列表，不要重复派发'});
        }
      }
    } catch(e) {close();issue='项目通信失败，请检查项目目录并重新连接'; onError(e);}
  }
  return {connect,close,scan,status};
}
