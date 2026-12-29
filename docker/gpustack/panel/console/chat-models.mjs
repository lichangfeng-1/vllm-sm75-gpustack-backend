// T3.1/T3.2 模型连接（DSH 提供商形态）＋快速会话模型来源设置化。
// 形状对齐 DSH dsh-llm-pi-ai 的 PiAiProviderProfile：
//   providers.<id> = { displayName, api, baseURL, models:[{id}], apiKeyEnv/凭据 }
// 面板侧以 SQLite records(kind='model-connection') 落盘；Key 只写不读（对外只给 hasKey）。
// 快速会话模型下拉值：GPUStack 引擎用纯 model id；配置连接用 "<provider>:<model>"。
import { PI_AI_APIS } from "./llm-piai.mjs";
// T2.7：4 协议（与 DSH 模型设置 UI 同标签/同 api id）；协议执行层见 llm-piai.mjs（pi-ai）。
// T2.10：同步校验仍用静态回退 PI_AI_APIS（normalizeConnection/saveConnection 为同步 API）；
// streamChat 已按 llm-piai.mjs resolveProtocols() 从 DSH 插件 supportedProtocols() 派生——两者由 test/llm-piai.test.mjs T210-4 断言相等保持不漂移。
export const CONNECTION_APIS = [...PI_AI_APIS];
// MODEL-SETTINGS：默认配置（来自引擎探针）固定占用该 Provider ID，用户连接不得占用，避免混淆。
export const RESERVED_PROVIDER_IDS = ["gpustack-engine"];

export function normalizeConnection(input, previous = null) {
  const raw = input && typeof input === 'object' ? input : {};
  const id = String(raw.id ?? previous?.id ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id))
    throw Error('Provider ID 仅允许小写字母、数字和连字符（≤32 位）');
  if (RESERVED_PROVIDER_IDS.includes(id))
    throw Error('保留的 Provider ID：' + id + '（默认配置占用）');
  const name = String(raw.name ?? previous?.name ?? id).trim();
  if (name.length > 64) throw Error('显示名称最多 64 个字符');
  const api = String(raw.api ?? previous?.api ?? 'openai-completions').trim();
  if (!CONNECTION_APIS.includes(api))
    throw Error('不支持的 API 协议：仅支持 ' + CONNECTION_APIS.join('、'));
  const baseUrl = String(raw.baseUrl ?? previous?.baseUrl ?? '').trim().replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(baseUrl); } catch { throw Error('基础 URL 无效，例如 https://gateway.example/v1'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw Error('基础 URL 仅支持 http/https');
  const list = Array.isArray(raw.models)
    ? raw.models
    : String(raw.models ?? '').split(/[\n,]/);
  const models = [...new Set(list.map((m) => String(m).trim()).filter(Boolean))];
  if (!models.length) throw Error('至少填写一个模型 ID');
  if (models.length > 100) throw Error('单个连接最多 100 个模型');
  if (models.some((m) => m.length > 200 || /[\s\x00-\x1f]/.test(m)))
    throw Error('模型 ID 不能含空白或控制字符');
  let apiKey = previous?.apiKey || '';
  if (raw.clearKey === true) apiKey = '';
  if (typeof raw.apiKey === 'string' && raw.apiKey.trim() !== '') {
    const key = raw.apiKey.trim();
    if (key.length > 512 || /[\s\x00-\x1f]/.test(key)) throw Error('API Key 格式无效');
    apiKey = key;
  }
  return { id, name, api, baseUrl, models, ...(apiKey ? { apiKey } : {}) };
}

export function publicConnection(c) {
  return {
    id: c.id, name: c.name, api: c.api, baseUrl: c.baseUrl,
    models: [...(c.models || [])], hasKey: !!c.apiKey,
  };
}

export function connectionList(store) {
  return store.list('model-connection').map(publicConnection);
}

export function saveConnection(store, input) {
  const id = String(input?.id ?? '').trim().toLowerCase();
  const previous = id ? store.get('model-connection', id) : null;
  const connection = normalizeConnection(input, previous);
  store.put('model-connection', connection.id, connection);
  return publicConnection(connection);
}

export function deleteConnection(store, id) {
  const key = String(id ?? '').trim().toLowerCase();
  if (!key) throw Error('缺少 Provider ID');
  const existed = !!store.get('model-connection', key);
  if (existed) store.remove('model-connection', key);
  // MODEL-SETTINGS：删除当前使用的用户自定义连接后，active 自动回到默认配置。
  // Q75 MULTI-ENGINE：按引擎分键（active:<engine_id>）的记录不在此枚举，由读取侧 reconcileActive 自愈回 default。
  if (existed && typeof store.get === 'function' && typeof store.put === 'function') {
    const active = store.get('model-access', 'active');
    if (active && active.mode === 'custom' &&
        String(active.provider || '').trim().toLowerCase() === key)
      store.put('model-access', 'active', { mode: 'default' });
  }
  return { deleted: existed };
}

export function chatModelValue(provider, model) {
  return provider + ':' + model;
}

// GPUStack 引擎模型在前（兼容旧行为：默认选中第一条），配置连接模型在后；按 value 去重。
export function mergeChatModels(localModels, connections) {
  const seen = new Set();
  const out = [];
  const push = (item) => { if (!seen.has(item.value)) { seen.add(item.value); out.push(item); } };
  for (const raw of localModels || []) {
    const model = String(raw || '').trim();
    if (!model) continue;
    push({ value: model, model, label: model + ' · GPUStack 引擎', provider: 'local', source: 'local' });
  }
  for (const c of connections || []) {
    for (const model of c.models || []) {
      push({
        value: chatModelValue(c.id, model), model,
        label: model + ' · ' + (c.name || c.id), provider: c.id, source: 'configured',
      });
    }
  }
  return out;
}

// 仅当 "<prefix>:<model>" 的 prefix 命中已保存连接时才改道；否则返回 null（走 GPUStack 引擎）。
export function resolveChatTarget(modelValue, connections) {
  const raw = String(modelValue ?? '');
  const at = raw.indexOf(':');
  if (at <= 0 || at === raw.length - 1) return null;
  const provider = raw.slice(0, at);
  const connection = (connections || []).find((c) => c.id === provider);
  if (!connection) return null;
  return { connection, model: raw.slice(at + 1) };
}

export function connectionChatUrl(connection) {
  return String(connection.baseUrl || '').replace(/\/+$/, '') + '/chat/completions';
}

// DSH「获取可用模型」：端点/鉴权头照 DSH dsh-llm-pi-ai discovery.ts 分派。
//   openai-completions / openai-responses：GET {base}/models，Bearer
//   anthropic-messages：GET {root}/v1/models?limit=1000（root=去尾斜杠与末尾 /v1），x-api-key + anthropic-version: 2023-06-01
//   google-generative-ai：GET {base}/models?pageSize=1000，x-goog-api-key（base 含版本段如 /v1beta）
// 失败抛可读错误。
export async function probeConnection({ baseUrl, apiKey, api = 'openai-completions', fetchImpl = fetch }) {
  const proto = String(api || 'openai-completions').trim();
  if (!CONNECTION_APIS.includes(proto)) throw Error('不支持的 API 协议：' + proto);
  const url = String(baseUrl || '').trim().replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(url); } catch { throw Error('基础 URL 无效，例如 https://gateway.example/v1'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw Error('基础 URL 仅支持 http/https');
  let target = url + '/models';
  let headers = {};
  if (proto === 'anthropic-messages') {
    const root = url.endsWith('/v1') ? url.slice(0, -3) : url;
    target = root + '/v1/models?limit=1000';
    headers['anthropic-version'] = '2023-06-01';
    if (apiKey) headers['x-api-key'] = apiKey;
  } else if (proto === 'google-generative-ai') {
    target = url + '/models?pageSize=1000';
    if (apiKey) headers['x-goog-api-key'] = apiKey;
  } else if (apiKey) {
    headers = { Authorization: 'Bearer ' + apiKey };
  }
  let r;
  try {
    r = await fetchImpl(target, { headers, signal: AbortSignal.timeout(8000) });
  } catch (e) {
    throw Error('无法连接模型端点：' + (e?.message || e));
  }
  if (!r.ok) throw Error('端点返回 HTTP ' + r.status);
  let d;
  try { d = await r.json(); } catch { throw Error('端点未返回 JSON 模型列表'); }
  let ids;
  if (proto === 'google-generative-ai') {
    // Gemini：models[].name 去 "models/" 前缀；声明了 supportedGenerationMethods 且不含 generateContent 的跳过（嵌入等模型）。
    ids = (Array.isArray(d?.models) ? d.models : [])
      .filter((m) => !Array.isArray(m?.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m?.name ?? '').replace(/^models\//, ''))
      .filter(Boolean);
  } else if (Array.isArray(d?.data)) {
    ids = d.data.map((m) => String(m?.id ?? '')).filter(Boolean);
  } else if (d?.models && typeof d.models === 'object' && !Array.isArray(d.models)) {
    // 兼容增强型网关的 models 富对象（对象键=请求 id），同 DSH discovery readListing。
    ids = Object.entries(d.models)
      .filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))
      .map(([k, v]) => String(k || v?.id || ''))
      .filter(Boolean);
  } else {
    ids = [];
  }
  if (!ids.length) throw Error('端点未返回模型列表，请手动填写模型 ID');
  return [...new Set(ids)];
}

// MODEL-CONSUMERS：/api/chat-models 响应体。引擎模型来源＝默认配置探针 model_access.models；
// 默认配置不可用时如实为空（不造假、不硬查引擎 /v1/models），用户自定义连接模型照常合并。
export function chatModelActiveValue(active) {
  if (!active || typeof active !== 'object') return null;
  if (active.mode === 'custom')
    return active.provider && active.model ? chatModelValue(active.provider, active.model) : null;
  return active.model || null;
}

export function chatModelsResponse({ defaultAccess, active, connections } = {}) {
  const local = defaultAccess && defaultAccess.available && Array.isArray(defaultAccess.models)
    ? defaultAccess.models : [];
  const safeActive = active && typeof active === 'object'
    ? active
    : { mode: 'default', provider: 'gpustack-engine', model: null };
  return {
    models: mergeChatModels(local, connections),
    active: safeActive,
    activeValue: chatModelActiveValue(safeActive),
  };
}
