// PANEL-v33（Q175 快速会话 DSH 风格重写）：底部状态条统计纯函数（浏览器与 node --test 共用）。
// 公式与测速页 extensions/speedtest/LLM_Speed_Test_v3_Python_Backend.html:3943-4175 同款：
//   预填时间：usage.prompt_eval_duration(纳秒)/1e6 → usage.prompt_eval_time(毫秒)
//            → timings.prompt_eval_duration(纳秒)/1e6 → timings.prompt_ms(毫秒)
//            → 无则回退端到端 firstTokenTime − startTime（标 ≈）。
//   prefillSpeed = prompt_tokens / (prefillTimeMs / 1000)。
// 缓存/增量：cached_tokens = usage.prompt_tokens_details.cached_tokens；
//   缓存命中率 = cached_tokens ÷ prompt_tokens；增量 N = prompt_tokens − cached_tokens。
// 热探测（「两次探测」诊断，全部标 ≈）：
//   缓存段速度 ≈ cached_tokens ÷ TTFT_hot；基线反推 t_cached ≈ TTFT_hot − 增量 N ÷ P_baseline。
// 两段分速（缓存段/增量段精确）不做：RT v0.2.1 无 per-request timings（上游候选）。

function finitePositive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteNonNegative(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

// 测速页公式：server timings 字段优先；全缺返回 null（调用方回退端到端）。
export function pickPrefillTimeMs({ usage = null, timings = null } = {}) {
  const u = usage && typeof usage === "object" ? usage : {};
  const t = timings && typeof timings === "object" ? timings : {};
  const fromNs = (value) => (finitePositive(value) ? value / 1e6 : null);
  const fromMs = (value) => (finitePositive(value) ? value : null);
  return (
    fromNs(u.prompt_eval_duration) ??
    fromMs(u.prompt_eval_time) ??
    fromNs(t.prompt_eval_duration) ??
    fromMs(t.prompt_ms) ??
    null
  );
}

// usage → 输入/输出/缓存/增量（缺失字段保持 null，不造假）。
export function usageBreakdown(usage) {
  if (!usage || typeof usage !== "object") return null;
  const promptTokens = finiteNonNegative(usage.prompt_tokens) ? usage.prompt_tokens : null;
  const completionTokens = finiteNonNegative(usage.completion_tokens) ? usage.completion_tokens : null;
  const cachedRaw = usage.prompt_tokens_details?.cached_tokens;
  const cachedTokens = finiteNonNegative(cachedRaw) ? cachedRaw : null;
  const hasPrompt = promptTokens !== null && promptTokens > 0;
  return {
    promptTokens,
    completionTokens,
    cachedTokens,
    cacheHitPct: hasPrompt && cachedTokens !== null ? (100 * cachedTokens) / promptTokens : null,
    deltaTokens: hasPrompt && cachedTokens !== null ? Math.max(0, promptTokens - cachedTokens) : null,
  };
}

// 预填：server timings 优先，否则端到端（firstTokenMs − startMs），与测速页同口径。
export function computePrefillStats({ usage, timings, startMs, firstTokenMs } = {}) {
  const b = usageBreakdown(usage);
  if (!b || !(b.promptTokens > 0)) return null;
  const serverMs = pickPrefillTimeMs({ usage, timings });
  const e2eMs =
    finitePositive(firstTokenMs) && finiteNonNegative(startMs) && firstTokenMs > startMs
      ? firstTokenMs - startMs
      : null;
  const prefillTimeMs = serverMs ?? e2eMs;
  if (!finitePositive(prefillTimeMs)) return null;
  return {
    promptTokens: b.promptTokens,
    prefillTimeMs,
    prefillSpeed: b.promptTokens / (prefillTimeMs / 1000),
    source: serverMs !== null ? "server-timings" : "e2e",
    approx: serverMs === null,
  };
}

// 平均生成（现有口径：completion_tokens ÷ 首响应到结束）。
export function computeOutputSpeed({ usage, firstTokenMs, endMs } = {}) {
  const b = usageBreakdown(usage);
  if (!b || b.completionTokens === null) return null;
  if (!finitePositive(firstTokenMs) || !finitePositive(endMs) || endMs <= firstTokenMs) return null;
  return b.completionTokens / ((endMs - firstTokenMs) / 1000);
}

// W3/Q207：逐消息调试信息（思考摘要行后追加 summary；消息底部 footer 加耗时；缺失字段「—」不伪造）。
// 输入/输出 Token 来自该次请求 usage（输出 completion_tokens 含思考 Token，RT UsageInfo 暂无 reasoning_tokens）；
// 思考＝思考链字符数（reason.length）；耗时＝发送到结束（ms）。
function metaNumber(value) {
  return finiteNonNegative(value) ? String(value) : "—";
}
export function buildMessageMetaSummary(meta) {
  const m = meta && typeof meta === "object" ? meta : {};
  return `输入 ${metaNumber(m.promptTokens)} / 输出 ${metaNumber(m.completionTokens)} Token · 思考 ${metaNumber(m.reasoningChars)} 字符`;
}
export function buildMessageMetaFooter(meta) {
  const m = meta && typeof meta === "object" ? meta : {};
  const base = buildMessageMetaSummary(m);
  return finiteNonNegative(m.elapsedMs) ? base + ` · 耗时 ${(m.elapsedMs / 1000).toFixed(1)} 秒` : base;
}

// 底部状态条 pills：现有全保留（阶段/模型/耗时/首响应/已接收字符/输入输出 Token/缓存命中/平均生成）
// ＋新增 缓存命中 C tokens（Y%）/增量 N/预填 ≈V tok/s。
export function buildChatStatusItems({
  phase = "",
  model = "",
  nowMs = null,
  startMs = null,
  firstMs = null,
  chars = 0,
  usage = null,
  timings = null,
  ended = false,
} = {}) {
  const items = [];
  items.push({ text: String(phase || ""), phase: true });
  if (model) items.push({ text: String(model) });
  const elapsedS =
    finitePositive(nowMs) && finiteNonNegative(startMs) ? Math.max(0, (nowMs - startMs) / 1000) : 0;
  items.push({ text: `耗时 ${elapsedS.toFixed(1)} 秒` });
  const firstS = finitePositive(firstMs) && finiteNonNegative(startMs) ? (firstMs - startMs) / 1000 : null;
  items.push({ text: firstS === null ? "首响应等待中" : `首响应 ${firstS.toFixed(2)} 秒` });
  // OBS-1：已接收字符＝正文（不含思考链），与保存/回显的消息正文同口径；输出 Token 为服务端 usage 口径（含思考）。
  items.push({ text: `已接收 ${finiteNonNegative(chars) ? chars : 0} 字符`, title: "正文（不含思考链）字符数；与保存的消息正文同口径" });
  const b = usageBreakdown(usage);
  if (b) {
    items.push({ text: `输入 ${b.promptTokens ?? "—"} / 输出 ${b.completionTokens ?? "—"} Token`, title: "输入＝prompt_tokens（含缓存命中）；输出＝completion_tokens（服务端 usage 口径，含思考 Token）" });
    if (b.cachedTokens !== null && b.promptTokens > 0) {
      items.push({
        text: `缓存命中 ${b.cachedTokens} tokens（${b.cacheHitPct.toFixed(0)}%）`,
        title: "usage.prompt_tokens_details.cached_tokens ÷ prompt_tokens",
      });
      items.push({
        text: `增量 ${b.deltaTokens} tokens`,
        title: "增量 N = prompt_tokens − cached_tokens（本次未命中缓存、实际预填的 token）",
      });
    }
    const prefill = computePrefillStats({ usage, timings, startMs, firstTokenMs: firstMs });
    if (prefill) {
      items.push({
        text: `预填 ≈${prefill.prefillSpeed.toFixed(1)} tok/s`,
        title:
          prefill.source === "server-timings"
            ? `来源：服务器 timings（prompt_tokens ÷ 预填 ${prefill.prefillTimeMs.toFixed(1)} ms，与测速页同款）`
            : "≈ 端到端：prompt_tokens ÷ (首响应 − 发送)，含网络/排队；测速页同款公式回退",
      });
    }
    const outputSpeed = computeOutputSpeed({ usage, firstTokenMs: firstMs, endMs: nowMs });
    if (outputSpeed !== null) {
      items.push({
        text: `平均生成 ${outputSpeed.toFixed(1)} tok/s`,
        title: "生成 Token / 首个内容到结束的时间，包含思考 Token；不是引擎瞬时吞吐",
      });
    }
  } else {
    items.push({ text: ended ? "Token 用量未返回" : "Token 统计中" });
  }
  return items;
}

// 热探测「缓存段速度」≈ C ÷ TTFT_hot。
export function estimateCachedSegmentSpeed({ cachedTokens, ttftHotMs } = {}) {
  if (!finitePositive(cachedTokens) || !finitePositive(ttftHotMs)) return null;
  return cachedTokens / (ttftHotMs / 1000);
}

// 基线反推：t_cached ≈ TTFT_hot − N ÷ P_baseline（P_baseline＝冷预填基线 tok/s）。
export function estimateCachedTimeMs({ ttftMs, deltaTokens, baselinePrefillTokS } = {}) {
  if (!finitePositive(ttftMs) || !finiteNonNegative(deltaTokens) || !finitePositive(baselinePrefillTokS)) {
    return null;
  }
  const deltaMs = (deltaTokens / baselinePrefillTokS) * 1000;
  const raw = ttftMs - deltaMs;
  return { deltaMs, tCachedMs: Math.max(0, raw), clamped: raw < 0 };
}

// 热探测诊断条 pills（全部标 ≈）。
export function buildHotProbeItems({
  hotUsage = null,
  originalUsage = null,
  ttftHotMs = null,
  baselinePrefillTokS = null,
} = {}) {
  if (!finitePositive(ttftHotMs)) return [];
  const items = [{ text: `热探测 首响应 ${(ttftHotMs / 1000).toFixed(2)} 秒` }];
  const hot = usageBreakdown(hotUsage) || {};
  const orig = usageBreakdown(originalUsage) || {};
  const cached = hot.cachedTokens ?? orig.cachedTokens ?? null;
  const prompt = hot.promptTokens ?? orig.promptTokens ?? null;
  const delta =
    hot.deltaTokens ??
    orig.deltaTokens ??
    (prompt !== null && cached !== null ? Math.max(0, prompt - cached) : null);
  const cachedSpeed = estimateCachedSegmentSpeed({ cachedTokens: cached, ttftHotMs });
  if (cachedSpeed !== null) {
    items.push({
      text: `缓存段 ≈${cachedSpeed.toFixed(1)} tok/s（${cached} tokens ÷ ${(ttftHotMs / 1000).toFixed(2)} 秒）`,
      title: "≈ 以热探测首响应视为缓存段耗时：cached_tokens ÷ TTFT_hot",
    });
  }
  const est = estimateCachedTimeMs({ ttftMs: ttftHotMs, deltaTokens: delta, baselinePrefillTokS });
  if (est) {
    items.push({
      text: `t_cached ≈${Math.round(est.tCachedMs)} ms（TTFT ${Math.round(ttftHotMs)} − 增量 ${delta} ÷ 基线 ${baselinePrefillTokS.toFixed(1)} tok/s${est.clamped ? "；为负取 0" : ""}）`,
      title: "≈ 基线反推：t_cached ≈ TTFT_hot − N ÷ P_baseline（P_baseline＝最近一次未命中缓存的冷预填速度）",
    });
  } else if (delta !== null) {
    items.push({ text: "t_cached ≈ —（缺冷预填基线）", title: "先发一次未命中缓存的请求以记录 P_baseline" });
  }
  return items;
}

// 只有明确 cached_tokens === 0 的已完成请求才更新冷预填基线（缺失字段不算冷）。
export function isColdPrefillBaseline(usage) {
  const b = usageBreakdown(usage);
  return !!b && b.cachedTokens === 0 && b.promptTokens > 0;
}
