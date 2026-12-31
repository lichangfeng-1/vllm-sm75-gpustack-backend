import {argValue, parseTokenCount} from './public/context-config.js';
import fs from 'node:fs';
import {chatConfig, harnessThinking, thinkingBudgets} from './chat-config.mjs';

const DSH_ROOT = process.env.SM75_DSH_ROOT || '/dsh';

export function harnessPath(url) {
  return url.replace(/^\/(?:dsh|harness-ui)(?=\/|\?|$)/, '') || '/';
}

// MODEL-SETTINGS：DSH 默认模型接入与设置页「默认配置」同源（defaultAccessFromProbe）。
// 探针未就绪/不可用时保持旧 env 拼法兜底（不得当作设置页「默认配置」显示）。
export function managedHarnessConfig(profile, defaultAccess = null) {
  const args = profile.args;
  const argModel = argValue(args, '--served-model-name', args[0]);
  const probe = defaultAccess && defaultAccess.available ? defaultAccess : null;
  const model =
    probe && Array.isArray(probe.models) && probe.models.length ? probe.models[0] : argModel;
  const contextWindow = parseTokenCount(argValue(args, '--max-model-len'), {auto: true});
  const probeBase =
    probe && typeof probe.baseUrl === 'string' && probe.baseUrl
      ? probe.baseUrl.replace(/\/+$/, '')
      : '';
  const fallbackBase =
    (process.env.SM75_ENGINE_URL || `http://127.0.0.1:${profile.port}`).replace(/\/+$/, '') + '/v1';
  const baseURL = probeBase || fallbackBase;
  return {
    provider: {
      apiKeyEnv: 'SM75_ENGINE_KEY', api: 'openai-completions', thinkingBudgets,
      baseURL,
      // Q186（v35 修正，窗口V34-HARNESS-FIX）：DSH pi-ai 的 compat 门控里
      // allowEmptySignature 只在 anthropic-messages 协议 offer（ANTHROPIC_COMPAT_GATE）；
      // sm75-local 是 openai-completions，route-level compat 带该键会被严格校验拒绝
      // （"sets compat \"allowEmptySignature\", but no model on the route speaks a protocol
      //  that takes it; it exists on anthropic-messages"）→ sm75-workbench 在 local-provider
      // 阶段写设置失败 → /sm75/ready 503 → /api/harness/start 60s 超时 400。
      // openai-completions 无 thinking signature 概念，故不写该键；RT anthropic 路径的
      // allowEmptySignature 在 gpustack(anthropic-messages) provider（用户手动，面板不动）。
      compat: {supportsDeveloperRole: false, maxTokensField: 'max_tokens'},
      models: [{id: model, input: chatConfig(profile).input, ...harnessThinking(profile),
        ...(contextWindow > 0 ? {contextWindow} : {}),
        // The harness only sends thinking_token_budget when it can clamp it
        // against a total cap (ceiling - 1024); without maxTokens the budget is
        // dropped and reasoning runs unbounded. 64K leaves 16K thinking + ~48K
        // answer, and keeps at least 4K of prompt room on smaller contexts.
        maxTokens: Math.min(65536, contextWindow > 0 ? Math.max(2048, contextWindow - 4096) : 65536)}],
    },
    defaultModel: {provider: 'sm75-local', model},
  };
}

export function harnessPatch(config) {
  return [
    {id: 'ui-brand-official', disabled: true},
    {id: 'system-prompt', config: {personaPrefix: '你是 Ultra 工作台中的智能体。除非用户明确要求其他语言，默认使用简体中文回应，包括进度、工具失败和权限说明。代码、命令及错误标识保留原文；不得把工具失败描述为任务已完成。'}},
    // The container has no desktop XDG directory service. This config is only
    // the native first-use directory policy, not a Workspace registry edit.
    // Native initializeDefault reuses existing workspaces without renaming them.
    {id: 'workspace-controller', config: {documentsDirectory: DSH_ROOT + '/workspace'}},
    // The upstream web profile disables its query index while exposing search.
    {id: 'session-query-sqlite', config: {path: DSH_ROOT + '/home/indexes/session-search.sqlite', openAt: 'first-search'}},
    // Q89/D5（设计 §5.1-B）：Web profile 的右侧栏内置浏览器源码默认 disabled →
    // 经 --patch 覆盖层启用（不改 profile 文件）；row id 漂移由升级自检脚本检出。
    {id: 'ui-sidebar-browser', disabled: false},
    {insert: [
      {id: 'sm75-workbench', name: 'sm75-workbench', config},
      {id: 'sm75-brand', name: 'sm75-brand'},
      {id: 'dsh-watcher', name: 'dsh-watcher'},
      {id: 'sm75-workspace-tools', name: 'sm75-workspace-tools'},
    ]},
  ];
}

// A legacy settings document is imported asynchronously by Harness once. Update
// only the same managed values before that one import so its interleaved write
// cannot restore a previous engine. Never recreate the obsolete document.
export function legacyHarnessConfig(file, config, parse, owner = 1000) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || (process.platform !== 'win32' && stat.uid !== owner))
    throw Error('Legacy Harness settings must be a regular file owned by the Harness user');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== stat.ino || opened.dev !== stat.dev)
      throw Error('Legacy Harness settings changed during migration');
    const old = parse(fs.readFileSync(fd, 'utf8')) || {};
    if (typeof old !== 'object' || Array.isArray(old)) throw Error('Invalid legacy Harness settings');
    return {...old,
      'llm-pi-ai': {...old['llm-pi-ai'], providers: {...old['llm-pi-ai']?.providers, 'sm75-local': config.provider}},
      'agent-default-model': {...config.defaultModel},
    };
  } finally { fs.closeSync(fd); }
}
