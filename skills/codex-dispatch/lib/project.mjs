import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { existingPaths } from './managed.mjs';
import { printCompletion } from './completion.mjs';

export const projectHelp = '打开 DispatchDock，开启托管，在「连接 → Antigravity」连接可信的 Git 仓库，再从该仓库根目录运行 --check。';
export const maxBytes = 128 * 1024;
export const lifetime = 15000;

// 只在用户选择的根目录内交换消息，拒绝链接、目录替换及共享硬链接。
export function checkedDir(root, create = false) {
  let dir = realpathSync(root);
  if (dir !== root) throw Error('项目根目录已变更，请重新连接');
  for (const segment of ['.codex-runs','antigravity']) {
    dir = join(dir,segment);
    if (create) {
      try { mkdirSync(dir,{mode:0o700}); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) throw Error('项目通信目录必须是普通目录');
  }
  return dir;
}

export function readMessage(file) {
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) throw Error('项目消息文件无效');
  return JSON.parse(readFileSync(file,'utf8'));
}

export function sendMessage(file, value) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maxBytes) throw Error('任务过长，请改用仓库内的任务说明文件');
  const tmp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp,text,{flag:'wx',mode:0o600});
  try { renameSync(tmp,file); } catch (error) { removeMessage(tmp); throw error; }
}

export function removeMessage(file) {
  try { unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

export function connection(root) {
  try {
    const dir = checkedDir(realpathSync(root));
    const link = readMessage(join(dir,'active.json'));
    if (link.v === 1 && typeof link.key === 'string' && Number.isFinite(link.at) && Math.abs(Date.now()-link.at) < lifetime)
      return {dir,key:link.key};
  } catch (e) {
    if (e.code !== 'ENOENT') throw Error('无法安全读取项目连接。' + projectHelp);
  }
}

export async function viaProject(root, args, { dir, key }) {
  const base = join(dir,randomUUID()), request = base+'.request.json', reply = base+'.reply.json';
  const deadline = Date.now()+lifetime;
  let paths;
  sendMessage(request,{v:1,key,at:Date.now(),args});
  try {
    for (;;) {
      let msg;
      try { msg=readMessage(reply); } catch(e) { if (e.code!=='ENOENT') throw e; }
      if (msg && msg.key===key) {
        if (msg.error) throw Error(msg.error);
        if (msg.name && !paths) {
          if (typeof msg.name !== 'string' || /[\\/:\x00-\x1f]/.test(msg.name) || ['.','..'].includes(msg.name)) throw Error('项目回执无效');
          paths = existingPaths(resolve(root),msg.name);
          console.log('记录名：'+paths.name+'\n进度：'+paths.progress+'\n托管：任务已交给 DispatchDock（Antigravity 项目连接）');
        }
        if (Number.isInteger(msg.exit)) {
          if (msg.text) console.log(msg.text);
          return paths ? printCompletion(msg.exit,paths) : msg.exit;
        }
      }
      if ((!paths && Date.now()>=deadline) || connection(root)?.key !== key) {
        throw Error('项目连接不可用或回执超时，任务可能已接手。请查看任务列表或重新连接后用 --wait 核对，不要重复派发。');
      }
      await delay(200);
    }
  } finally {
    // 只能收回尚未被软件认领的请求。
    if (connection(root)?.key===key) { removeMessage(request); removeMessage(reply); }
  }
}
