// W6a 顶栏/每卡数据源切换：有探针 last-known 帧时优先用探针帧，无则回退旧路径（只加不改旧）。
// 协议：探针上报帧 schema sm75.probe.v1（字段见 probe/README.md）。
// 输出 shape 与 live-summary.mjs liveSummary() / hardware.py / standalone powerState() 对齐，前端无需改。
// 仅依赖语言内置；由 server.mjs 在三路由头引用，可独立单测。

// ts 防御：协议为 epoch 秒；若帧误传毫秒量级（>1e12）则原样当毫秒用。
function frameMs(ts) {
  if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
  return ts > 1e12 ? Math.round(ts) : Math.round(ts * 1000);
}

// 选择探针帧（Q75 多引擎扩展；PANEL-v32 §E 修订：stale 不参与 env/自动选择）：
// - 显式 engine_id：该引擎在册即返回（stale/无帧也返回该引擎，不回退到其它引擎）；不在册 → null
// - 未显式指定：env.SM75_ENGINE_ID（别名 SM75_PROBE_ENGINE_ID）命中且非 stale → 该引擎；
//   否则仅 1 个非 stale 在册引擎 → 该引擎；stale 引擎不参与 env/自动选择 → null
export function selectProbeFrame(state, { engine_id, env = process.env } = {}) {
  const engines = state && typeof state.engines === "object" ? state.engines : null;
  if (!engines) return null;
  const pick = (id) => {
    const entry = engines[id];
    if (!entry || typeof entry !== "object") return null;
    return {
      engine_id: id,
      entry,
      frame: entry.frame && typeof entry.frame === "object" ? entry.frame : null,
    };
  };
  const explicit = typeof engine_id === "string" ? engine_id.trim() : "";
  if (explicit) return pick(explicit);
  const usable = (sel) => !!(sel && sel.frame && !(sel.entry && sel.entry.stale));
  for (const id of [env.SM75_ENGINE_ID, env.SM75_PROBE_ENGINE_ID]) {
    if (typeof id !== "string" || !id) continue;
    const sel = pick(id);
    if (usable(sel)) return sel;
  }
  const keys = Object.keys(engines).filter((k) => usable(pick(k)));
  if (keys.length === 1) return pick(keys[0]);
  return null;
}

// Q75 多引擎：引擎元数据列表（选择器/徽标/响应 engine 字段用），按 engine_id 升序（确定性，"第一引擎"=首项）。
export function listEngines(state) {
  const engines = state && state.engines && typeof state.engines === "object" ? state.engines : {};
  const rows = [];
  for (const engine_id of Object.keys(engines)) {
    const entry = engines[engine_id];
    if (!entry || typeof entry !== "object") continue;
    const frame = entry.frame && typeof entry.frame === "object" ? entry.frame : null;
    const ma =
      frame && frame.model_access && typeof frame.model_access === "object" && !Array.isArray(frame.model_access)
        ? frame.model_access
        : null;
    const engineModel = frame && frame.engine && typeof frame.engine.model === "string" ? frame.engine.model : "";
    const maModel = ma && Array.isArray(ma.models) && typeof ma.models[0] === "string" ? ma.models[0] : "";
    rows.push({
      engine_id,
      model: engineModel || maModel || null,
      runtime: frame && typeof frame.runtime === "string" && frame.runtime ? frame.runtime : null,
      online: !!frame && !entry.stale,
      updatedAt: frame && Number.isFinite(frame.ts) ? frame.ts : null,
      stale: !!entry.stale,
      hasModelAccess: !!ma,
    });
  }
  rows.sort((a, b) => (a.engine_id < b.engine_id ? -1 : a.engine_id > b.engine_id ? 1 : 0));
  return rows;
}

// Q75：解析当前请求使用的引擎。PANEL-v32 §E：env/自动选择跳过 stale 引擎（显式指定不变）。
// 优先级：显式 engine_id（body.engine_id / ?engine= / x-sm75-engine）→ env SM75_ENGINE_ID（别名 SM75_PROBE_ENGINE_ID，须非 stale）
//        → 第一个在线（非 stale 且有帧）引擎。全 stale → no_engine（不把 stale 帧当自动结果）。
// 返回 { engine_id, error, engines }；error: null | "unknown_engine"（显式指定但不存在）| "no_engine"（无可用引擎上报）。
export function resolveEngine(state, { engine_id, env = process.env } = {}) {
  const engines = state && state.engines && typeof state.engines === "object" ? state.engines : {};
  const enginesList = listEngines(state);
  const explicit = typeof engine_id === "string" ? engine_id.trim() : "";
  if (explicit) {
    const entry = Object.prototype.hasOwnProperty.call(engines, explicit) ? engines[explicit] : null;
    if (entry && typeof entry === "object")
      return { engine_id: explicit, error: null, engines: enginesList };
    return { engine_id: explicit, error: "unknown_engine", engines: enginesList };
  }
  for (const id of [env.SM75_ENGINE_ID, env.SM75_PROBE_ENGINE_ID]) {
    if (typeof id !== "string" || !id) continue;
    const entry = Object.prototype.hasOwnProperty.call(engines, id) ? engines[id] : null;
    if (entry && typeof entry === "object" && !entry.stale)
      return { engine_id: id, error: null, engines: enginesList };
  }
  const online = enginesList.find((e) => e.online);
  if (online) return { engine_id: online.engine_id, error: null, engines: enginesList };
  return { engine_id: null, error: "no_engine", engines: [] };
}

// Q75：当前请求的引擎显式指定。主用：GET ?engine=<id> / POST body.engine_id；备选：header x-sm75-engine。
// 优先级：body.engine_id → query engine → x-sm75-engine → ""（未指定，由 resolveEngine 取 env/唯一/第一）。
export function requestedEngineId(req, payload) {
  const fromBody =
    payload && typeof payload === "object" && typeof payload.engine_id === "string"
      ? payload.engine_id.trim()
      : "";
  if (fromBody) return fromBody;
  let fromQuery = "";
  try {
    fromQuery = (new URL(req?.url || "/", "http://localhost").searchParams.get("engine") || "").trim();
  } catch {}
  if (fromQuery) return fromQuery;
  const headers = req?.headers || {};
  const fromHeader = headers["x-sm75-engine"] ?? headers["X-SM75-Engine"] ?? "";
  return String(fromHeader || "").trim();
}

// PANEL-v37（Q192/F-MON-4/K3）：探针帧顶层 host 透传（PROBE-r6 13 键＋A114 预留 4 键 = 17 键白名单）。
// 逐项 Number.isFinite 守卫：缺失/非法→null（不抛、不造假）；字符串键仅 string；disk 仅数组逐项归一；非对象→null。
const HOST_NUM_KEYS = [
  "cpu_freq_mhz", "cpu_usage_pct",
  "load1", "load5", "load15",
  "mem_total_kib", "mem_used_kib", "mem_available_kib",
  "swap_total_kib", "swap_used_kib",
  "uptime_s", "cpu_temp_c",
  "net_rx_kib_s", "net_tx_kib_s",
];
const hnum = (v) => (Number.isFinite(v) ? v : null);
export function normalizeHost(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {
    cpu_model: typeof raw.cpu_model === "string" ? raw.cpu_model : null,
    hostname: typeof raw.hostname === "string" ? raw.hostname : null,
  };
  for (const key of HOST_NUM_KEYS) out[key] = hnum(raw[key]);
  out.disk = Array.isArray(raw.disk)
    ? raw.disk
        .filter((d) => d && typeof d === "object" && !Array.isArray(d))
        .map((d) => ({
          mount: typeof d.mount === "string" ? d.mount : null,
          total_kib: hnum(d.total_kib ?? d.total),
          used_kib: hnum(d.used_kib ?? d.used),
          avail_kib: hnum(d.avail_kib ?? d.avail),
          used_pct: hnum(d.used_pct),
        }))
    : null;
  return out;
}

// 与 liveSummary() 同形：fresh 门控语义对齐旧路径（非 fresh 时 prefill/decode/kv/cacheHit/gpus 不给旧值）。
// 差异：无 60s 窗口差分，windowPrefill/windowDecode 与 prefill/decode 同值；
// cacheSeconds/ssd_kv 帧有则透传，无则由调用方走 metrics 兜底或保持隐藏；
// gpus 全量透传＋帧 gpu_ids 作「本行使用」标记输出 gpuRowIds（全量显示，不过滤）。
export function liveSummaryFromProbe(frame, entry, { now = Date.now() } = {}) {
  const hasFrame = !!(frame && typeof frame === "object");
  const sampledAt = hasFrame ? frameMs(frame.ts) : null;
  let fresh;
  if (!hasFrame) fresh = false;
  else if (entry && typeof entry.stale === "boolean") fresh = !entry.stale;
  else {
    // entry 缺 stale 时自算：now − frame.ts ≤ max(3×interval_s, 15s)（协议§四默认 15s）
    const interval = entry && Number.isFinite(entry.interval_s) ? entry.interval_s : 2;
    const limitMs = Math.max(3 * interval, 15) * 1000;
    fresh = sampledAt !== null && now - sampledAt <= limitMs && now >= sampledAt;
  }
  const eng = (frame && frame.engine) || {};
  const num = (v) => (Number.isFinite(v) ? v : null);
  // Q134-①：帧直报字段透传（PROBE-r3 增报 ssd_kv/cacheSeconds 时原样过账；缺失留给 metrics 兜底/隐藏，不造假）。
  const ssdKv =
    frame && frame.ssd_kv && typeof frame.ssd_kv === "object" && !Array.isArray(frame.ssd_kv)
      ? frame.ssd_kv
      : null;
  const cacheSecondsFrame =
    num(frame && frame.cacheSeconds) ?? num(frame && frame.cache_seconds);
  const prefill = fresh ? num(eng.prefill_tps) : null;
  const decode = fresh ? num(eng.decode_tps) : null;
  // 全量显示（替换早先的「按行过滤」）：GPU 区帧读到几张显示几张；
  // 帧带 gpu_ids（本行分配卡，PROBE-r4）时原样透传为 gpuRowIds 供前端「本行使用」标记；
  // 旧帧无 gpu_ids → gpuRowIds=null，全量显示无标记。不做隐匿过滤。
  const gpusSrc = fresh && Array.isArray(frame && frame.gpus) ? frame.gpus : [];
  const gpuRowIds =
    frame && Array.isArray(frame.gpu_ids)
      ? frame.gpu_ids.filter((x) => Number.isInteger(x)).sort((a, b) => a - b)
      : null;
  const gpus = gpusSrc.map((g) => ({
    index: g.index ?? null,
    temp: g.temp ?? null,
    power: g.power_w ?? null,
    utilization:
      Number.isFinite(g.util) && g.util >= 0 && g.util <= 100 ? g.util : null,
    memory:
      Number.isFinite(g.mem_used_mib) && Number.isFinite(g.mem_total_mib) &&
      g.mem_total_mib > 0 && g.mem_used_mib >= 0 && g.mem_used_mib <= g.mem_total_mib
        ? (100 * g.mem_used_mib) / g.mem_total_mib
        : null,
  }));
  const complete = (key) =>
    gpus.length > 0 && gpus.every((g) => Number.isFinite(g[key]));
  return {
    fresh,
    sampledAt,
    prefill,
    decode,
    requestTiming: {
      prefill,
      decode,
      sampledAt,
      active: null,
      contract: "sm75.probe.v1",
      scope: "probe",
    },
    windowPrefill: prefill,
    windowDecode: decode,
    kv: fresh ? num(eng.kv_cache_pct) : null,
    cacheHit: fresh ? num(eng.prefix_cache_hit_pct) : null,
    // Q134-①：帧若直报窗口秒数则透传（配合前端 title 标注实际窗口）；否则维持 null（探针侧无 60s 差分口径）。
    cacheSeconds: fresh ? cacheSecondsFrame : null,
    ssd_kv: fresh ? ssdKv : null,
    // Q134-②（新口径）：全量出卡＋本行卡标记（row=本行使用；null=探针未标记）。
    gpuRowIds: gpus.length ? gpuRowIds : null,
    temperature: complete("temp") ? Math.max(...gpus.map((g) => g.temp)) : null,
    power: complete("power") ? gpus.reduce((sum, g) => sum + g.power, 0) : null,
    utilization: complete("utilization") ? Math.max(...gpus.map((g) => g.utilization)) : null,
    memory: complete("memory") ? Math.max(...gpus.map((g) => g.memory)) : null,
    gpus,
    // PANEL-v37（K3）：主机指标透传（逐字段 null 容忍；非 fresh 由前端按 fresh/sampledAt 标「数据滞后」）。
    host: normalizeHost(frame && frame.host),
  };
}

// 近似 hardware.py 输出：snake_case 帧字段 → camelCase 面板字段；缺字段 null；追加 source/stale 标记（不断旧消费）。
// Q134-②（新口径）：全量出卡不过滤；帧 gpu_ids → gpu_row_ids（本行使用卡标记，供前端高亮/徽标；null=未标记）。
export function hardwareFromProbe(frame, entry) {
  const gpusRaw = Array.isArray(frame && frame.gpus) ? frame.gpus : [];
  const rowIds =
    frame && Array.isArray(frame.gpu_ids)
      ? frame.gpu_ids.filter((x) => Number.isInteger(x)).sort((a, b) => a - b)
      : null;
  const gpus = gpusRaw.map((g) => ({
    index: g.index ?? null,
    uuid: g.uuid ?? null,
    name: g.name ?? null,
    usedMiB: g.mem_used_mib ?? null,
    totalMiB: g.mem_total_mib ?? null,
    util: g.util ?? null,
    temp: g.temp ?? null,
    power: g.power_w ?? null,
    pstate: g.pstate ?? null,
    bdf: g.bdf ?? null,
    coreMHz: g.core_mhz ?? null,
    memoryMHz: g.mem_mhz ?? null,
    pcieGen: g.pcie_gen ?? null,
    pcieMaxGen: g.pcie_max_gen ?? null,
    pcieWidth: g.pcie_width ?? null,
    pcieMaxWidth: g.pcie_max_width ?? null,
    rxKBps: g.pcie_rx_kbps ?? null,
    txKBps: g.pcie_tx_kbps ?? null,
  }));
  return {
    time: (frame && frame.ts) ?? null,
    gpus,
    gpu_row_ids: rowIds,
    p2p: (frame && frame.p2p) ?? [],
    topology: (frame && frame.topology) ?? {},
    source: "probe",
    stale: !!(entry && entry.stale),
  };
}

// 供 /api/live-summary 的 powerState 字段：对齐旧 /tmp/pstate-state.json 消费面（mode/idle_remaining/idle_timeout）。
// 帧内 power.state（idle|active|pending）→ 旧 mode；前端按 idle/active/其他 渲染三态文案，pending 落「P8待生效」与旧语义一致。
export function powerFromProbe(frame, entry) {
  const p = frame && frame.power;
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  return {
    mode: p.state ?? null,
    idle_remaining: Number.isFinite(p.idle_remaining_s) ? p.idle_remaining_s : null,
    pstate_low: p.pstate_low ?? null,
    pstate_high: p.pstate_high ?? null,
    idle_timeout: p.idle_timeout_s ?? null,
  };
}
