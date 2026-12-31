// PANEL-v32 §C/§E：监控引擎自动跟随默认卡（GPUStack API /v2/model-routes → route-targets → model-instances）
// ＋ engine_id 自动对 GPUStack 实例名（按端口匹配探针帧）。纯函数（fetchImpl 可注入），失败可读不抛。
// 多活动行取 API 返回的第一个活动行，不阻断；401/不可达→返回 ok:false 由前端退回手动选择器并提示。
// PANEL-v34（Q181 R2 修正口径）：GPUStack 管理 API＝可选配置（managementApi 参数/服务端 env 显式注入）；
// 红线：不得拿默认卡（OpenAI 兼容 baseUrl，如公网反代 …/v1）的 origin 去查 /v2，也不把模型卡 key 当管理凭据。
// 未配置/401/403/404/不可达/无路由 → 优雅降级：按探针帧自动选第一个在线且非 stale 引擎；无可选则保留手动选择器；
// 提示文案中性（不复述 API 鉴权/HTTP 403 式红错）。
import { listEngines } from "./probe-summary.mjs";

export const MANAGEMENT_API_UNCONFIGURED = "management-api-unconfigured";

function originOf(baseUrl) {
  try {
    const u = new URL(String(baseUrl || ""));
    return ["http:", "https:"].includes(u.protocol) ? u.origin : "";
  } catch {
    return "";
  }
}

function listOf(data, keys) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") {
    for (const key of keys) if (Array.isArray(data[key])) return data[key];
  }
  return [];
}

function routeNames(route) {
  if (!route || typeof route !== "object") return [];
  return [
    route.name,
    route.route_name,
    route.model_name,
    route.modelName,
    route.model && typeof route.model === "object" ? route.model.name : route.model,
  ]
    .filter((x) => typeof x === "string" && x.trim())
    .map((x) => x.trim());
}

function modelIdOf(target) {
  const candidates = [
    target?.model_id,
    target?.modelId,
    target?.model?.id,
    target?.model?.model_id,
    target?.target_model_id,
  ];
  for (const value of candidates) {
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return null;
}

// 探针帧 → 引擎端口（frame.model_access.baseUrl 的 port；兜底 frame.engine.port）。
export function enginePortOf(frame) {
  const ma = frame && frame.model_access;
  if (ma && typeof ma.baseUrl === "string" && ma.baseUrl) {
    try {
      const u = new URL(ma.baseUrl);
      const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
      if (Number.isFinite(port) && port > 0) return port;
    } catch {}
  }
  const p = Number(frame?.engine?.port);
  return Number.isFinite(p) && p > 0 ? p : null;
}

// 按端口把 GPUStack 实例端口匹配到已上报探针帧（返回 {engine_id, port, stale} 或 null）。
export function matchEngineByPort(state, ports) {
  const engines = state && state.engines && typeof state.engines === "object" ? state.engines : {};
  const wanted = new Set((Array.isArray(ports) ? ports : [ports]).map(Number).filter((n) => Number.isFinite(n)));
  if (!wanted.size) return null;
  for (const engine_id of Object.keys(engines).sort()) {
    const entry = engines[engine_id];
    if (!entry || typeof entry !== "object") continue;
    const port = enginePortOf(entry.frame);
    if (port != null && wanted.has(port))
      return { engine_id, port, stale: !!entry.stale };
  }
  return null;
}

async function apiGet(origin, path, apiKey, fetchImpl, timeoutMs) {
  if (typeof fetchImpl !== "function") return { error: "no-fetch", message: "当前环境无法请求 GPUStack API" };
  const headers = {};
  if (apiKey) headers.Authorization = "Bearer " + apiKey;
  let r;
  try {
    r = await fetchImpl(origin + path, {
      headers,
      signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch (error) {
    return { error: "unreachable", message: "GPUStack API 不可达：" + (error?.message || error) };
  }
  if (r.status === 401 || r.status === 403)
    return { error: "unauthorized", message: "GPUStack 管理 API 凭据未通过（HTTP " + r.status + "）" };
  if (!r.ok) return { error: "http-" + r.status, message: "GPUStack 管理 API 返回 HTTP " + r.status };
  try {
    return { data: await r.json() };
  } catch {
    return { error: "invalid-json", message: "GPUStack API 未返回 JSON" };
  }
}

// 探针帧兜底：第一个在线且非 stale 的引擎（listEngines 已按 engine_id 升序，确定性「第一」）。
export function probeFallbackEngine(state) {
  const online = listEngines(state).find((e) => e.online);
  if (!online) return null;
  const entry = state && state.engines && typeof state.engines === "object" ? state.engines[online.engine_id] : null;
  const frame = entry && entry.frame && typeof entry.frame === "object" ? entry.frame : null;
  const port = frame ? enginePortOf(frame) : null;
  return { engine_id: online.engine_id, engine_name: online.model || online.engine_id, port };
}

// 优雅降级结果：优先探针帧第一个在线非 stale 引擎；无 → ok:false 保留手动选择器（中性文案）。
function degradedResult(state, reason) {
  const fb = probeFallbackEngine(state);
  if (fb)
    return { ok: true, degraded: true, mode: "probe", reason, ...fb, message: "已按在线探针引擎自动选择" };
  return {
    ok: false,
    degraded: true,
    mode: "probe",
    reason,
    message:
      reason === MANAGEMENT_API_UNCONFIGURED
        ? "未配置 GPUStack 管理 API，且暂无在线探针引擎"
        : "GPUStack 管理 API 暂不可用，且暂无在线探针引擎",
  };
}

// 默认卡（或指定 card）→ {ok, degraded, mode, engine_id, engine_name(实例名), port, instance, route_id, model_id, reason?, message?}。
// managementApi: {baseUrl, apiKey} 显式 GPUStack 管理 API（可选）；缺省 → 不发起任何 /v2 请求，直接探针帧降级。
export async function discoverEngineForCard(card, state, { fetchImpl = globalThis.fetch, timeoutMs = 4000, managementApi = null } = {}) {
  const apiBase = originOf(managementApi && managementApi.baseUrl);
  const apiKey = managementApi && typeof managementApi.apiKey === "string" ? managementApi.apiKey : "";
  if (!apiBase) return degradedResult(state, MANAGEMENT_API_UNCONFIGURED);
  if (!card || !card.model || !card.baseUrl) return degradedResult(state, "unconfigured");
  const origin = apiBase;
  const routesRes = await apiGet(origin, "/v2/model-routes", apiKey, fetchImpl, timeoutMs);
  if (routesRes.error) return degradedResult(state, routesRes.error);
  const routes = listOf(routesRes.data, ["items", "routes", "data"]);
  const route = routes.find((r) => routeNames(r).includes(card.model));
  if (!route) return degradedResult(state, "route-not-found");
  const routeId = route.id ?? route.route_id ?? null;
  if (routeId === null || routeId === undefined) return degradedResult(state, "route-invalid");
  const targetsRes = await apiGet(
    origin,
    "/v2/model-route-targets?route_id=" + encodeURIComponent(String(routeId)),
    apiKey,
    fetchImpl,
    timeoutMs,
  );
  if (targetsRes.error) return degradedResult(state, targetsRes.error);
  const targets = listOf(targetsRes.data, ["items", "targets", "data"]);
  if (!targets.length) return degradedResult(state, "no-active-target");
  // 多活动行取 API 返回的第一个活动行（weight 缺省或 >0 视为活动），不阻断。
  const active = targets.filter((t) => {
    const w = t && typeof t === "object" ? t.weight : undefined;
    return w === undefined || w === null || Number(w) > 0;
  });
  const first = (active.length ? active : targets)[0];
  const modelId = modelIdOf(first);
  if (modelId === null) return degradedResult(state, "no-model-id");
  const instRes = await apiGet(
    origin,
    "/v2/model-instances?model_id=" + encodeURIComponent(String(modelId)),
    apiKey,
    fetchImpl,
    timeoutMs,
  );
  if (instRes.error) return degradedResult(state, instRes.error);
  const instances = listOf(instRes.data, ["items", "instances", "data"]);
  if (!instances.length) return degradedResult(state, "no-instance");
  const instance = instances[0] || {};
  const ports = (Array.isArray(instance.ports) ? instance.ports : [])
    .map((p) => Number(p))
    .filter((p) => Number.isFinite(p) && p > 0);
  const match = matchEngineByPort(state, ports);
  const engineName = typeof instance.name === "string" ? instance.name : "";
  return {
    ok: true,
    degraded: false,
    mode: "gpuStack-api",
    route_id: routeId,
    model_id: modelId,
    instance: {
      id: instance.id ?? null,
      name: engineName,
      ports,
      worker_id: instance.worker_id ?? null,
      state: instance.state ?? instance.status ?? null,
    },
    engine_id: match?.engine_id || null,
    engine_name: engineName || null,
    port: ports[0] ?? match?.port ?? null,
    ...(match ? {} : { message: "探针帧中未找到端口匹配的引擎" + (ports.length ? "（port " + ports.join("/") + "）" : "") }),
  };
}
