// MODEL-SETTINGS：模型接入「默认配置（来自 GPUStack 引擎探针 model_access）＋用户自定义连接＋当前使用切换」。
// 契约：帧顶层 model_access 与模型接入设置（默认接入/用户连接/当前使用切换）。
// 纯函数模块（无 fs/网络），可独立单测。Key 值只留在 store 内，绝不进入 publicState。
import { selectProbeFrame } from "./probe-summary.mjs";

export const ENGINE_PROVIDER_ID = "gpustack-engine";
export const ACTIVE_KIND = "model-access";
export const ACTIVE_ID = "active";

const PROBE_FIXED_NAME = "GPUStack 引擎";
const PROBE_FIXED_API = "openai-completions";

// 取选定引擎帧的 model_access；帧缺失或 model_access 为 null/非法 → waiting-probe。
// 严格遵守「不得回退 env/硬编码来伪造默认配置」：不可用就如实不可用。
// Q75：engine_id 显式指定引擎（按选中/指定引擎取，stale 不回退其它引擎）；缺省沿用 env→唯一→null 旧行为。
export function defaultAccessFromProbe(state, { env = process.env, engine_id } = {}) {
  const selected = selectProbeFrame(state, { env, engine_id });
  if (!selected || !selected.frame) return { available: false, reason: "waiting-probe" };
  const ma = selected.frame.model_access;
  if (!ma || typeof ma !== "object" || Array.isArray(ma))
    return { available: false, reason: "waiting-probe" };
  const baseUrl = typeof ma.baseUrl === "string" ? ma.baseUrl.trim().replace(/\/+$/, "") : "";
  let urlOk = false;
  try {
    const parsed = new URL(baseUrl);
    urlOk = ["http:", "https:"].includes(parsed.protocol);
  } catch {}
  const rawModels = Array.isArray(ma.models) ? ma.models : [];
  const models = [...new Set(rawModels.map((m) => String(m ?? "").trim()).filter(Boolean))];
  if (!urlOk || !models.length) return { available: false, reason: "waiting-probe" };
  const updatedAt = Number.isFinite(ma.updatedAt)
    ? ma.updatedAt
    : Number.isFinite(selected.frame.ts)
      ? selected.frame.ts
      : null;
  return {
    available: true,
    engineId: selected.engine_id,
    name: typeof ma.name === "string" && ma.name.trim() ? ma.name.trim() : PROBE_FIXED_NAME,
    api: typeof ma.api === "string" && ma.api.trim() ? ma.api.trim() : PROBE_FIXED_API,
    baseUrl,
    models,
    hasKey: !!ma.hasKey,
    updatedAt,
    stale: !!(selected.entry && selected.entry.stale),
  };
}

function normalizeActive(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return { mode: "default" };
  if (record.mode === "custom") {
    const provider = String(record.provider ?? "").trim().toLowerCase();
    const model = String(record.model ?? "").trim();
    if (provider && model && provider !== ENGINE_PROVIDER_ID)
      return { mode: "custom", provider, model };
    return { mode: "default" };
  }
  if (record.mode === "default") {
    const model = String(record.model ?? "").trim();
    return model ? { mode: "default", model } : { mode: "default" };
  }
  return { mode: "default" };
}

// Q75 多引擎：active 记录按 engine_id 分开存（"active:<engine_id>"）；无 engine_id 时沿用旧全局键 "active"。
export function activeRecordId(engine_id) {
  const id = typeof engine_id === "string" ? engine_id.trim() : "";
  return id ? `${ACTIVE_ID}:${id}` : ACTIVE_ID;
}

// 当前使用记录；无记录/invalid → {mode:"default"}。
// 指定 engine_id 时先读 "active:<engine_id>"；无该记录则回退旧全局 "active"（单引擎升级不丢选择，无记录仍=default）。
export function getActive(store, { engine_id } = {}) {
  try {
    const key = activeRecordId(engine_id);
    let record = store?.get?.(ACTIVE_KIND, key);
    if ((record === undefined || record === null) && key !== ACTIVE_ID)
      record = store?.get?.(ACTIVE_KIND, ACTIVE_ID);
    return normalizeActive(record);
  } catch {
    return { mode: "default" };
  }
}

// 读取时自愈：active=custom 但对应连接已被删除（或模型已不在其列表）→ 自动回默认并落盘。
export function reconcileActive(store, { engine_id } = {}) {
  const active = getActive(store, { engine_id });
  if (active.mode === "custom") {
    const conn = store?.get?.("model-connection", active.provider);
    if (!conn || !Array.isArray(conn.models) || !conn.models.includes(active.model)) {
      const fallback = { mode: "default" };
      try {
        store?.put?.(ACTIVE_KIND, activeRecordId(engine_id), fallback);
      } catch {}
      return fallback;
    }
  }
  return active;
}

// set_default(model?)：model 缺省取默认配置 models[0]；不在默认 models 中 → 抛错（路由层 400）。
export function setActiveDefault(store, { state, env = process.env, model, engine_id } = {}) {
  const def = defaultAccessFromProbe(state, { env, engine_id });
  if (!def.available) throw Error("默认配置不可用：等待引擎上报");
  const wanted =
    model === undefined || model === null || String(model).trim() === ""
      ? def.models[0]
      : String(model).trim();
  if (!def.models.includes(wanted))
    throw Error("模型不在默认配置的模型列表中：" + wanted);
  const value = { mode: "default", model: wanted };
  store.put(ACTIVE_KIND, activeRecordId(engine_id), value);
  return value;
}

// set_custom(provider, model)：provider 须为已存 model-connection，且 model 在其 models 中；否则抛错。
export function setActiveCustom(store, provider, model, { engine_id } = {}) {
  const id = String(provider ?? "").trim().toLowerCase();
  const modelId = String(model ?? "").trim();
  if (!id) throw Error("缺少 Provider ID");
  const conn = store.get("model-connection", id);
  if (!conn) throw Error("模型连接不存在：" + id);
  if (!modelId || !Array.isArray(conn.models) || !conn.models.includes(modelId))
    throw Error("模型不在该连接的模型列表中：" + modelId);
  const value = { mode: "custom", provider: id, model: modelId };
  store.put(ACTIVE_KIND, activeRecordId(engine_id), value);
  return value;
}

// restore_default：置回 {mode:"default"}，下次解析/展示取引擎探针最新默认配置。
export function restoreActiveDefault(store, { engine_id } = {}) {
  const value = { mode: "default" };
  store.put(ACTIVE_KIND, activeRecordId(engine_id), value);
  return value;
}

// 给后续消费端（快速会话 / 3 个测试 / 其他服务端调用）解析当前生效接入。
// custom 返回的 apiKey 仅供服务端使用，绝不经 publicState 外传。
// Q75：engine_id 指定引擎 → 该引擎的 active/default target；缺省旧行为。
export function resolveActiveModelAccess(state, store, { env = process.env, engine_id } = {}) {
  const active = reconcileActive(store, { engine_id });
  if (active.mode === "custom") {
    const conn = store?.get?.("model-connection", active.provider);
    if (!conn) return { available: false, reason: "missing-connection" };
    if (!Array.isArray(conn.models) || !conn.models.includes(active.model))
      return { available: false, reason: "unknown-model" };
    return {
      available: true,
      api: conn.api || "openai-completions",
      baseUrl: conn.baseUrl,
      model: active.model,
      provider: conn.id,
      name: conn.name || conn.id,
      apiKey: conn.apiKey || "",
      hasKey: !!conn.apiKey,
    };
  }
  const def = defaultAccessFromProbe(state, { env, engine_id });
  if (!def.available) return { available: false, reason: def.reason };
  const model =
    active.model && def.models.includes(active.model) ? active.model : def.models[0];
  return {
    available: true,
    api: "openai-completions",
    baseUrl: def.baseUrl,
    model,
    provider: ENGINE_PROVIDER_ID,
    name: def.name,
    hasKey: def.hasKey,
    source: "probe",
  };
}

function publicConn(c) {
  return {
    id: c.id,
    name: c.name,
    api: c.api,
    baseUrl: c.baseUrl,
    models: Array.isArray(c.models) ? [...c.models] : [],
    hasKey: typeof c.hasKey === "boolean" ? !!(c.hasKey || c.apiKey) : !!c.apiKey,
  };
}

// 给 UI 的 JSON：{default, connections, active}；绝不包含 apiKey（含已存连接上的 apiKey）。
export function publicState(state, connections, store, { env = process.env, engine_id } = {}) {
  const active = reconcileActive(store, { engine_id });
  const rows = Array.isArray(connections)
    ? connections
    : store && typeof store.list === "function"
      ? store.list("model-connection")
      : [];
  const def = defaultAccessFromProbe(state, { env, engine_id });
  let publicActive;
  if (active.mode === "custom") {
    publicActive = { mode: "custom", provider: active.provider, model: active.model };
  } else {
    const model = def.available
      ? active.model && def.models.includes(active.model)
        ? active.model
        : def.models[0]
      : null;
    publicActive = { mode: "default", provider: ENGINE_PROVIDER_ID, model };
  }
  return {
    default: def,
    connections: rows.map(publicConn),
    active: publicActive,
  };
}

// ---------- MODEL-CONSUMERS：快速会话 / 3 个测试（speedtest、SQL、BenchLocal）统一消费当前使用配置 ----------
// 方案 A（Q73）：只支持 OpenAI 兼容协议（openai-completions）；其他协议如实返回 test-requires-openai，不静默改道。
export function openAiRootUrl(baseUrl) {
  return String(baseUrl ?? "").trim().replace(/\/+$/, "").replace(/\/v1$/, "");
}

export function openAiChatCompletionsUrl(baseUrl) {
  return String(baseUrl ?? "").trim().replace(/\/+$/, "") + "/chat/completions";
}

// 当前使用配置 → OpenAI 兼容 target（服务端解析；custom 的 apiKey 仅在服务端/受保护页面内使用，绝不进 publicState）。
// 默认配置：apiKey 取面板侧 engineKey()（hasKey=false 时留空）；custom：connection.apiKey。
export function resolveActiveOpenAiTarget(state, store, { env = process.env, apiKey = "", engine_id } = {}) {
  const resolved = resolveActiveModelAccess(state, store, { env, engine_id });
  if (!resolved.available) return { available: false, reason: resolved.reason };
  const api = resolved.api || "openai-completions";
  if (api !== "openai-completions")
    return { available: false, reason: "test-requires-openai", provider: resolved.provider, name: resolved.name, api };
  const baseUrl = String(resolved.baseUrl ?? "").trim().replace(/\/+$/, "");
  let urlOk = false;
  try {
    urlOk = ["http:", "https:"].includes(new URL(baseUrl).protocol);
  } catch {}
  if (!urlOk)
    return { available: false, reason: "invalid-base-url", provider: resolved.provider, name: resolved.name, api };
  const isDefault = resolved.provider === ENGINE_PROVIDER_ID;
  const hasKey = !!resolved.hasKey;
  return {
    available: true,
    api,
    baseUrl,
    model: resolved.model,
    provider: resolved.provider,
    name: resolved.name,
    apiKey: isDefault ? (hasKey ? String(apiKey || "") : "") : String(resolved.apiKey || ""),
    hasKey,
    ...(isDefault ? { source: "probe" } : {}),
  };
}

// 可读不可用提示（页面横幅 / 转发接口错误 / BenchLocal 文案共用）。
export function targetUnavailableMessage(target) {
  const reason = String(target?.reason || "unavailable");
  if (reason === "test-requires-openai") {
    const name = target?.name ? "「" + target.name + "」" : "";
    const api = target?.api ? String(target.api) : "非 OpenAI 兼容";
    return "当前使用的模型连接" + name + "使用 " + api + " 协议；测试仅支持 OpenAI 兼容协议（openai-completions）";
  }
  if (reason === "waiting-probe") return "默认配置不可用：等待引擎上报";
  // PANEL-v32 §B：统一未配置文案（默认卡缺失）。
  if (reason === "unconfigured") return "未配置：去设置→模型接入填写";
  if (reason === "unknown-card") return "配置卡片不存在，请到设置→模型接入重新选择";
  if (reason === "invalid-model") return "配置卡片缺少模型名称，请到设置→模型接入填写";
  if (reason === "missing-connection") return "当前使用的模型连接不存在，请重新选择";
  if (reason === "unknown-model") return "当前使用的模型不在该连接的模型列表中";
  if (reason === "invalid-base-url") return "当前使用的模型地址无效";
  return "当前使用的模型配置不可用";
}

// BenchLocal 上下文（纯函数；server 负责查 status / 组装 snapshot 与 identity）。
// requireReady=true：default 不可用/非 OpenAI 协议/引擎未就绪 → 明确抛错；custom OpenAI 连接直接可用。
export function benchModelContextFromTarget(target, {
  requireReady = false,
  profile = null,
  engineState = null,
  capabilities = { toggle: false, budget: false },
  snapshot = null,
  identity = null,
  engineKey = "",
  isCurrent = () => true,
} = {}) {
  const usable = !!(target && target.available && (target.api || "openai-completions") === "openai-completions");
  if (!usable) {
    const info = target && target.available === false
      ? target
      : { available: false, reason: "test-requires-openai", api: target?.api, name: target?.name };
    const message = targetUnavailableMessage(info);
    if (requireReady) throw Error(message);
    return {
      available: false,
      running: false,
      loading: false,
      reason: info.reason || "unavailable",
      message,
      modelName: "",
      profileName: target?.name || "",
      capabilities: { toggle: false, budget: false, reason: message },
    };
  }
  const isDefault = target.provider === ENGINE_PROVIDER_ID;
  const loading = isDefault && !!engineState?.running && !!engineState.phase && engineState.phase !== "ready";
  const running = isDefault ? !!engineState?.running && !loading : true;
  const base = {
    available: true,
    running,
    loading,
    modelName: target.model,
    profileName: target.name || (isDefault ? PROBE_FIXED_NAME : target.provider),
    source: isDefault ? "default" : "custom",
    capabilities,
  };
  if (!requireReady) return base;
  if (isDefault && !running)
    throw Error(loading ? "模型正在加载，请稍后再开始评测" : "请先启动当前模型");
  return {
    ...base,
    url: openAiRootUrl(target.baseUrl),
    model: target.model,
    profile: isDefault && profile ? profile.id : (isDefault ? ENGINE_PROVIDER_ID : target.provider),
    snapshot: snapshot || (isDefault
      ? { engine: "GPUStack 引擎", kv: null, context: null, tp: null, quantization: "auto", speculation: { method: "none", tokens: 0, draft: null } }
      : { engine: "自定义 OpenAI 兼容 API", kv: "unknown", context: "unknown", tp: "unknown", quantization: "unknown", speculation: { method: "none", tokens: 0, draft: null } }),
    identity: identity ?? null,
    engineKey,
    isCurrent,
  };
}
