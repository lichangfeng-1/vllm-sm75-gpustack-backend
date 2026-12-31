import fs from 'node:fs';
import path from 'node:path';
// W3/Q205（参考 DSH THINKING_LEVELS）：完整思考强度词表（升序）＋中文标签＋各档预算上限（token）。
export const THINKING_LEVELS=['off','minimal','low','medium','high','xhigh','max'];
export const THINKING_LEVEL_LABELS={off:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最大'};
export const thinkingBudgets={minimal:512,low:1024,medium:4096,high:16384,xhigh:32768,max:65536};
export function chatConfig(p){
 const val=k=>{const i=p.args.indexOf(k);if(i>=0)return p.args[i+1];const pre=k+'=';const eq=p.args.find(a=>a.startsWith(pre));return eq===undefined?undefined:eq.slice(pre.length);};
 let generation={};const source=val('--generation-config');
 try{generation=JSON.parse(fs.readFileSync(path.join(source&&source!=='auto'&&source!=='vllm'?source:p.args[0],'generation_config.json'),'utf8'));}catch{}
 try{Object.assign(generation,JSON.parse(val('--override-generation-config')||'{}'));}catch{}
 const sampling={};for(const k of ['temperature','top_p','top_k','min_p','repetition_penalty','presence_penalty','frequency_penalty','max_new_tokens'])if(typeof generation[k]==='number')sampling[k==='max_new_tokens'?'max_tokens':k]=generation[k];
 return {input:modelInput(p),sampling,thinking:!!val('--reasoning-parser'),thinkingParser:val('--reasoning-parser'),budgets:thinkingBudgets,source:Object.keys(sampling).length?'模型生成配置':'推理服务默认值'};
}
export function harnessThinking(p){
 const cfg = chatConfig(p);
 // W3/Q205＋v45：qwen4（chat-template）开放 DSH 完整 7 档并全映射到模板可接受值：
 // 模板只接受 xhigh/medium/low（reasoning_effort=='high' 别名为 xhigh；其它值 raise）→ minimal→low、max→xhigh 归并；
 // off→enable_thinking:false 且 omitWhenOff 不传 effort。
 // 其他带推理解析器的模型走 token-budget 模式：开放 DSH 全量 7 档（按模型/parser 能力声明，不写死仅 3 档）。
 if (cfg.thinkingParser === 'qwen4') return {
   reasoningEfforts: {off:null, minimal:'low', low:'low', medium:'medium', high:'high', xhigh:'xhigh', max:'xhigh'},
   compat: {thinkingFormat:'chat-template', chatTemplateKwargs:{
     enable_thinking:{$var:'thinking.enabled'}, reasoning_effort:{$var:'thinking.effort', omitWhenOff:true},
   }},
 };
 return cfg.thinking?{reasoningEfforts:{off:null,minimal:'minimal',low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:'max'},compat:{thinkingFormat:'qwen-chat-template',thinkingTokenBudgetField:'thinking_token_budget'}}:{};}
// W3/Q205：chat-config 响应能力声明——下拉档位/请求映射模式（reasoning-effort|token-budget）由 harnessThinking 推出。
export function chatThinkingCapabilities(p) {
 const cfg = chatConfig(p);
 if (!cfg.thinking) return {thinkingLevels:[], thinkingMode:'', effortMap:{}, thinkingLabels:THINKING_LEVEL_LABELS};
 const h = harnessThinking(p);
 const efforts = h && h.reasoningEfforts && typeof h.reasoningEfforts === 'object' ? h.reasoningEfforts : {};
 const thinkingLevels = THINKING_LEVELS.filter(l => Object.prototype.hasOwnProperty.call(efforts, l));
 const compat = h && h.compat && typeof h.compat === 'object' ? h.compat : {};
 const thinkingMode = compat.chatTemplateKwargs && compat.chatTemplateKwargs.reasoning_effort ? 'reasoning-effort' : (compat.thinkingTokenBudgetField ? 'token-budget' : '');
 const effortMap = {};
 for (const l of thinkingLevels) if (typeof efforts[l] === 'string') effortMap[l] = efforts[l];
 return {thinkingLevels, thinkingMode, effortMap, thinkingLabels:THINKING_LEVEL_LABELS};
}

function readFlagValue(args, flag) {
  let found = null;
  for (let i = 1; i < args.length; i++) {
    const tok = String(args[i]);
    if (tok === flag) found = args[i + 1] ?? null;
    else if (tok.startsWith(flag + '=')) found = tok.slice(flag.length + 1);
  }
  return found;
}

function parseMmCount(val) {
  if (val == null || val === '') return null;
  if (typeof val === 'object') {
    const c = Number(val.count);
    return Number.isSafeInteger(c) && c >= 0 ? c : null;
  }
  const n = Number(val);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

const DISABLED_MEDIA_LIMITS = Object.freeze({
  maxImages: 0,
  maxVideos: 0,
  videoFps: 2,
  videoMaxFrames: 32,
  allowImage: false,
  allowVideo: false,
  allowAudio: false,
});

// Q115-②：按上游 v0.2.1 `chat-config.mjs modelMediaLimits()` 适配（去掉 card-rules 推荐表依赖，
// 上限取 --limit-mm-per-prompt / 独立 flag，缺省对齐上游 DEFAULT_CHAT_MEDIA_LIMITS：图像 ≤64、视频 ≤2、2fps、≤32 帧）。
export function modelMediaLimits(p) {
  const args = Array.isArray(p?.args) ? p.args : [];
  if (!args.length) return { ...DISABLED_MEDIA_LIMITS };
  if (p?.disableVision === true || p?.vision === 'off' || p?.vision === false) return { ...DISABLED_MEDIA_LIMITS };
  if (args.includes('--language-model-only')) return { ...DISABLED_MEDIA_LIMITS };
  const cliVision = String(readFlagValue(args, '--vision') ?? '').trim().toLowerCase();
  if (['0', 'off', 'false', 'no', 'disabled'].includes(cliVision)) return { ...DISABLED_MEDIA_LIMITS };

  let limit = {};
  const mmRaw = readFlagValue(args, '--limit-mm-per-prompt');
  if (mmRaw) {
    try {
      const parsed = JSON.parse(mmRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) limit = parsed;
    } catch {}
  }
  const mmImages = parseMmCount(limit.image);
  const mmVideos = parseMmCount(limit.video);
  if (mmImages === 0) return { ...DISABLED_MEDIA_LIMITS };

  let hasVisionConfig = null;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(args[0], 'config.json'), 'utf8'));
    hasVisionConfig = Boolean(cfg.vision_config);
  } catch {
    hasVisionConfig = null;
  }
  const hasExplicitMm = mmRaw != null;
  if (hasVisionConfig === false) return { ...DISABLED_MEDIA_LIMITS };
  if (hasVisionConfig === null && !hasExplicitMm) return { ...DISABLED_MEDIA_LIMITS };

  const maxImages = mmImages != null && mmImages > 0 ? Math.min(128, mmImages) : 64;
  const maxVideos = mmVideos != null ? Math.min(8, Math.max(0, mmVideos)) : 0;
  const fpsNum = Number(readFlagValue(args, '--video-fps'));
  const videoFps = Number.isFinite(fpsNum) && fpsNum > 0 ? Math.min(8, Math.max(0.25, fpsNum)) : 2;
  const framesNum = Number(readFlagValue(args, '--video-max-frames'));
  const videoMaxFrames = Number.isSafeInteger(framesNum) && framesNum > 0 ? Math.min(128, Math.max(4, framesNum)) : 32;
  return {
    maxImages,
    maxVideos,
    videoFps,
    videoMaxFrames,
    allowImage: maxImages > 0,
    allowVideo: maxImages > 0 && maxVideos > 0,
    allowAudio: false,
  };
}

export function modelInput(p) {
  const limits = modelMediaLimits(p);
  if (!limits.allowImage) return ['text'];
  return limits.allowVideo ? ['text', 'image', 'video'] : ['text', 'image'];
}
