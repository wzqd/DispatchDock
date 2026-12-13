import { join } from 'node:path';
import { threadCandidates } from '../lib/threads.mjs';
import { validThreadId } from '../lib/paths.mjs';

const labels = { model: '模型', effort: '推理强度', tier: '档位', sandbox: '沙箱' };
const keys = Object.keys(labels);
const missing = error => /(?:not found|no rollout found|does not exist|archived|no session found)/i.test(error.message);

async function requested(server, root, settings) {
  let config = {};
  if (keys.some(key => settings[key] == null)) {
    try {
      ({ config } = await server.call('config/read', { cwd: root, includeLayers: false }, 5000));
      if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
    } catch { return null; }
  }
  return {
    model: settings.model ?? config.model ?? null,
    effort: settings.effort ?? config.model_reasoning_effort ?? null,
    tier: settings.tier ?? config.service_tier ?? null,
    sandbox: settings.sandbox ?? config.sandbox_mode ?? null,
  };
}

function reported(data) {
  const sandbox = data.sandbox ?? data.sandboxPolicy;
  const type = typeof sandbox === 'string' ? sandbox : sandbox?.type;
  return { model: data.model, effort: data.reasoningEffort, tier: data.serviceTier,
    sandbox: ({ readOnly: 'read-only', workspaceWrite: 'workspace-write', dangerFullAccess: 'danger-full-access' })[type] ?? type };
}

// 用户没指定时，服务可能补出具体模型和强度。单独保留初始值，以便区分内置默认与手动换挡。
export function initialDefaults(settings, data) {
  if (!settings) return;
  const actual = reported(data);
  const entries = keys.filter(key => settings[key] === null && typeof actual[key] === 'string').map(key => [key, actual[key]]);
  if (entries.length) return Object.fromEntries(entries);
}

function difference(candidate, data, wanted) {
  const actual = reported(data), saved = candidate.settings;
  const changes = [];
  for (const key of keys) {
    let value = actual[key] ?? saved?.[key];
    if (value === undefined) return '的设置无法确认';
    if (saved?.[key] === null && wanted[key] === null &&
        (candidate.defaults?.[key] === undefined || value === candidate.defaults[key])) continue;
    if (value !== wanted[key]) changes.push(`${labels[key]} ${value ?? '未设置'} → ${wanted[key] ?? '未设置'}`);
  }
  return changes.length ? ` 设置不同（${changes.join('，')}）` : '';
}

async function readThread(server, threadId) {
  if (!validThreadId(threadId)) return;
  try { return (await server.call('thread/read', { threadId })).thread; }
  catch (error) { if (!missing(error)) throw error; }
}

export async function selectThread(server, { root, home, role, opts, settings, projectManaged }) {
  if (opts.thread) {
    if (!await readThread(server, opts.thread)) throw Error(`找不到指定的对话 ${opts.thread}`);
    return { threadId: opts.thread, mode: 'specified', settings: null };
  }
  const wanted = await requested(server, root, settings);
  const fresh = { mode: 'new', settings: wanted };
  if (opts.newThread || opts.review || (projectManaged && (!wanted || settings.sandbox === 'read-only'))) return fresh;
  for (const candidate of threadCandidates(join(home, 'runs.jsonl'), root, role)) {
    // 仅复用同一项目连接派出的任务，避免接到其他派活方的对话。
    if (projectManaged && !/^agy-[a-f0-9-]{36}$/.test(candidate.id)) continue;
    const { threadId } = candidate;
    const data = await readThread(server, threadId);
    const reason = !data ? ' 已不存在' : wanted ? difference(candidate, data, wanted) : '';
    if (reason) {
      fresh.notice ??= `上次的对话 ${threadId}${reason}，已新开`;
      if (!data) return fresh;
      continue;
    }
    const archived = await server.call('thread/list', { archived: true, includedThreadIds: [threadId], limit: 1,
      sourceKinds: ['cli','vscode','exec','appServer','subAgent','subAgentReview','subAgentCompact','subAgentThreadSpawn','subAgentOther','unknown'] });
    if (archived.data.some(t => t.id === threadId)) {
      fresh.notice ??= `上次的对话 ${threadId} 已不存在，已新开`;
      return fresh;
    }
    return { mode: 'resume', threadId, settings: wanted ?? candidate.settings ?? null,
      defaults: wanted ? { ...candidate.defaults, ...initialDefaults(wanted, data) } : candidate.defaults,
      notice: wanted ? undefined : '读不到 Codex 当前的配置，没有核对设置，接着上次的对话' };
  }
  return fresh;
}
