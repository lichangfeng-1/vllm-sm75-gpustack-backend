// PANEL-v37（Q194/F-MON-3/K4）：KPI/主机卡每 1 秒刷新（原 5000ms）；单飞行；隐藏页暂停；失败退避 1→2→4→8s。
// 回退单点：REFRESH_MS 改回 5000、REQUEST_TIMEOUT_MS 改回 4000、BACKOFF_MS 同点复位即可（app.js refreshTimer 保持 5000 不动＝分频 1s/5s）。
export const REFRESH_MS = 1000;
export const REQUEST_TIMEOUT_MS = 2500;
export const BACKOFF_MS = [1000, 2000, 4000, 8000];

// Shared with the monitoring cards: load and temperature have different limits.
export function metricLevel(value, limits = [50, 75, 90]) {
  return !Number.isFinite(value) ? "unknown"
    : value >= limits[2] ? "high"
    : value >= limits[1] ? "elevated"
    : value >= limits[0] ? "medium" : "low";
}

// v46：顶部 KPI 条主机指标派生（探针帧 host 17 键；null/缺失→null，不伪造）。
// CPU/内存分级复用 metricLevel([50,75,90])；CPU 温度分级 [60,75,85]（与 GPU 温度同梯度）。
export function hostSummaryMetrics(host) {
  const h = host && typeof host === "object" ? host : null;
  const total = h ? Number(h.mem_total_kib) : null;
  const used = h ? Number(h.mem_used_kib) : null;
  const memPct = Number.isFinite(total) && total > 0 && Number.isFinite(used)
    ? Math.max(0, Math.min(100, (used / total) * 100)) : null;
  return {
    hostCpu: h && Number.isFinite(h.cpu_usage_pct) ? h.cpu_usage_pct : null,
    hostMem: memPct,
    hostTemp: h && Number.isFinite(h.cpu_temp_c) ? h.cpu_temp_c : null,
  };
}

export function engineStatus(data = {}) {
  if (data.running === false) return { text: "模型未运行", tone: "unknown", power: "" };
  if (data.running !== true) return { text: "状态待确认", tone: "unknown", power: "" };
  const idle = data.powerState?.mode === "idle";
  const power = data.powerMode !== "pstate" ? ""
    : idle ? "P8已进入"
    : data.powerState?.mode === "active" ? "驱动自动"
    : "P8待生效";
  return { text: data.fresh ? "模型运行" : "运行·待采样",
    tone: data.fresh ? "low" : "medium", power };
}

export function mountLiveSummary(
  host,
  { profile = () => "", enabled = () => true, engineId = () => "", onData = null } = {},
) {
  const root = host.shadowRoot || host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host{display:block;min-width:0;max-width:100%;color:var(--text,var(--dsw-alias-label-primary,inherit));font:400 calc(14px * var(--ui-fs,1))/1.5 var(--dsw-font-family,system-ui);font-variant-numeric:tabular-nums}
    :host([hidden]){display:none}
    .bar{display:flex;flex-wrap:nowrap;align-items:center;gap:calc(8px * var(--ui-fs,1));width:max-content;min-height:calc(36px * var(--ui-fs,1));padding-right:calc(2px * var(--ui-fs,1));box-sizing:border-box;overflow:visible;white-space:nowrap}
    .group{display:inline-flex;align-items:center;gap:calc(6px * var(--ui-fs,1));flex:0 0 auto;white-space:nowrap}
    .group + .group{border-left:1px solid var(--line,var(--dsw-alias-border-l3,#ccd3dc));padding-left:calc(8px * var(--ui-fs,1))}
    .status{display:inline-grid;grid-template-columns:6px 6em 4.4em;align-items:center;gap:calc(5px * var(--ui-fs,1));flex:0 0 auto;box-sizing:border-box;width:calc(10.4em + 25px * var(--ui-fs,1));padding-right:calc(8px * var(--ui-fs,1));font-size:calc(15px * var(--ui-fs,1));white-space:nowrap}
    .status .engine,.status .power{min-width:0;overflow:hidden;text-overflow:ellipsis}
    .status .short{display:none}
    .item{display:grid;grid-template-columns:var(--label-width,2em) auto;align-items:baseline;column-gap:calc(3px * var(--ui-fs,1));flex:0 0 auto;white-space:nowrap}
    /* PANEL-v28：shadow 作用域内恢复 [hidden] 语义——文档级 [hidden]{display:none!important}
       不穿 shadow 边界，UA 规则又会被上面 .item{display:grid}（作者规则）盖掉，导致
       ssdCell.hidden=true 仍显示「SSD —」（BROWSER-V27 E2E FAIL）。选择器 (0,2,0)>(0,1,0) 即可覆盖。 */
    .item[hidden]{display:none}
    .dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex-shrink:0}
    .label,.unit,.power{color:var(--muted,var(--dsw-alias-label-secondary,#8993a2))}
    .power.idle{color:var(--green,var(--dsw-alias-state-success-primary,#087f69))}
    /* ch slots use the numeric font, not the smaller label font. Units retain
       their own columns when samples change from unavailable to full values. */
    .reading{display:inline-grid;grid-template-columns:var(--number-width,4ch) var(--unit-width,1em);align-items:baseline;column-gap:calc(1px * var(--ui-fs,1));min-width:0;white-space:nowrap;font:400 calc(16px * var(--ui-fs,1))/1.5 var(--dsw-font-family,system-ui);font-variant-numeric:tabular-nums}
    .item b{min-width:0;overflow:hidden;text-align:right;font:inherit;font-variant-numeric:tabular-nums}
    .label,.unit{min-width:0;overflow:hidden;font-size:calc(14px * var(--ui-fs,1));font-weight:400}
    .item[data-metric=temperature]{--label-width:2.2em;--number-width:3ch;--unit-width:1.5em}
    .item[data-metric=power]{--number-width:5ch}
    /* Q98：P 与 D 统一显示 tok/s 单位列（不再对 P 隐藏单位），两列宽度一致不跳动。 */
    /* P1-1/U-07：P/D → 预填/解码（2 字标签列宽 2.2em），消除与 GPU 卡 P0（P-State）的同字母歧义。 */
    .item[data-metric=prefill]{--label-width:2.2em;--number-width:calc(3ch + 1em);--unit-width:2.5em}
    .item[data-metric=decode]{--label-width:2.2em;--number-width:calc(3ch + 1em);--unit-width:2.5em}
    .item[data-metric=kv]{--label-width:2.5ch;--number-width:4ch;--unit-width:1em}
    .item[data-metric=hostCpu]{--label-width:2.6em;--number-width:4ch;--unit-width:1em}
    .item[data-metric=hostMem]{--label-width:2.2em;--number-width:4ch;--unit-width:1em}
    .item[data-metric=hostTemp]{--label-width:3.4em;--number-width:3ch;--unit-width:1.5em}
    @media (min-width:1600px){.group{gap:calc(8px * var(--ui-fs,1))}.group + .group{padding-left:calc(10px * var(--ui-fs,1))}}
    /* P1-1：宽屏（≥1700）分组间距加大/分隔线留白，避免指标全挤在左侧。 */
    @media (min-width:1700px){.bar{min-width:100%;gap:calc(16px * var(--ui-fs,1))}.group{gap:calc(12px * var(--ui-fs,1))}.group + .group{padding-left:calc(20px * var(--ui-fs,1))}}
    @media (max-width:1450px){.bar{gap:calc(4px * var(--ui-fs,1))}.group{gap:calc(4px * var(--ui-fs,1))}.group + .group{padding-left:calc(5px * var(--ui-fs,1))}.status{display:inline-grid;grid-template-columns:6px 3em;gap:calc(4px * var(--ui-fs,1));flex:0 0 auto;width:calc(3em + 17px * var(--ui-fs,1));padding-right:calc(6px * var(--ui-fs,1))}.status .engine,.status .power{display:none}.status .short{display:inline;overflow:hidden;text-overflow:ellipsis}}
    @media (max-width:1050px){.item[data-metric=kv],.item[data-metric=cacheHit],.item[data-metric=prefill],.item[data-metric=decode]{display:none}}
    /* 主机次要项窄屏隐藏（≤1450 隐藏温度；≤1050 再隐藏内存，保留 CPU 使用率；≥1600 全显） */
    @media (max-width:1450px){.item[data-metric=hostTemp]{display:none}}
    @media (max-width:1050px){.item[data-metric=hostMem]{display:none}}
    [data-level=low]{color:var(--gpu-low,var(--dsw-alias-state-success-primary,#087f69))}
    [data-level=medium]{color:var(--gpu-medium,var(--dsw-alias-state-warn-primary,#8a6500))}
    [data-level=elevated]{color:var(--gpu-elevated,#c2680a)}
    [data-level=high]{color:var(--gpu-high,var(--dsw-alias-state-error-primary,#c62828))}
    [data-level=unknown]{color:var(--muted,var(--dsw-alias-label-secondary,#8993a2))}
    /* Q112/A57：0 值弱化（静音灰、常规字重），避免「0」与活跃读数同权重抢注意力。 */
    .reading b[data-zero="1"]{color:var(--muted,var(--dsw-alias-label-secondary,#8993a2));font-weight:400;opacity:.72}
    .reading b[data-level="unknown"]{color:var(--muted,var(--dsw-alias-label-secondary,#8993a2));font-weight:400}
    :host-context(body[data-ds-dark-theme]){--gpu-low:#58e0bc;--gpu-medium:#f5d35c;--gpu-elevated:#ffab55;--gpu-high:#ff7373;--green:#62e0b6}
    .bar:focus-visible{outline:2px solid var(--blue,var(--dsw-alias-link,#4285c5));outline-offset:-2px}
  </style><div class="bar" role="group" tabindex="0" aria-label="引擎运行状态与实时指标"><span class="status"><span class="dot" aria-hidden="true"></span><span class="engine">状态待确认</span><span class="power"></span><span class="short">待确认</span></span></div>`;
  const bar = root.querySelector(".bar"),
    status = root.querySelector(".status"),
    engine = root.querySelector(".engine"),
    power = root.querySelector(".power"),
    short = root.querySelector(".short");
  const fields = [
    ["temperature", "GPU", "°C", "可见 GPU 最高温度"],
    ["power", "功耗", "W", "可见 GPU 总功耗"],
    ["utilization", "核心", "%", "可见 GPU 中最高核心利用率；非核心频率"],
    ["memory", "显存", "%", "可见 GPU 中最高显存占用率（已用 / 总量），与 KV 缓存占用不同"],
    [
      "prefill",
      "预填",
      "tok/s",
      "预填＝Prefill（原 P）：llm test 口径：输入 token / 首个非空内容前耗时。使用精确 usage；API 服务端观测，不含客户端网络耗时。",
    ],
    [
      "decode",
      "解码",
      "tok/s",
      "解码＝Decode（原 D）：llm test 口径：全部输出 token / 首内容至流结束耗时。包含首批投机 token 和尾部 usage 等待；仅精确计数，缺失显示 —。API 服务端观测。",
    ],
    [
      "kv",
      "KV",
      "%",
      "引擎 GPU KV 缓存占用率，并非当前对话已用上下文比例",
    ],
    [
      "cacheHit",
      "命中",
      "%",
      "最近最多 60 秒前缀缓存查询命中率；无查询显示 —",
    ],
    ["hostCpu", "CPU", "%", "主机 CPU 使用率（探针 host 帧 /proc/stat 跨 tick；非 GPU）"],
    ["hostMem", "内存", "%", "主机内存占用率（已用 / 总量；探针 host 帧）"],
    ["hostTemp", "CPU温", "°C", "主机 CPU 温度（thermal/hwmon；容器内常不可读 → —）"],
  ];
  const groupDefs = [
    ["thermal", "温度功耗与 GPU 负载", ["temperature", "power", "utilization", "memory"]],
    ["host", "主机资源", ["hostCpu", "hostMem", "hostTemp"]],
    ["throughput", "吞吐（Prefill / Decode）", ["prefill", "decode"]],
    ["cache", "KV 缓存与前缀命中", ["kv", "cacheHit"]],
  ];
  const groupOf = new Map();
  for (const [key, label, metrics] of groupDefs) {
    const group = document.createElement("span");
    group.className = "group";
    group.dataset.group = key;
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    bar.append(group);
    for (const metric of metrics) groupOf.set(metric, group);
  }
  // Q115-③：L3 SSD 前缀缓存诊断格（上游 v0.2.1 ssd_kv 条件渲染移植）。
  // 仅当 live-summary 载荷携带 ssd_kv（探针/后端上报）时显示；无数据隐藏，不伪造。
  // v030MonitorCard（doctor/plan 诊断卡）依赖 /console-api/diagnostics，我方面板尚无该接口 → 本窗不硬接，登记待办。
  const ssdGroup = bar.querySelector('.group[data-group="cache"]');
  const ssdCell = document.createElement("span");
  ssdCell.className = "item";
  ssdCell.dataset.metric = "ssd";
  ssdCell.innerHTML = `<span class="label">SSD</span><span class="reading"><b>—</b><span class="unit">GiB</span></span>`;
  ssdCell.hidden = true;
  if (ssdGroup) ssdGroup.append(ssdCell);
  const ssdValue = ssdCell.querySelector("b");
  const fmtBytesGiB = (b) => {
    if (!Number.isFinite(b) || b <= 0) return "—";
    const gi = b / 2 ** 30;
    return gi >= 10 ? String(Math.round(gi)) : gi >= 1 ? gi.toFixed(1) : (b / 2 ** 20).toFixed(0) + "M";
  };
  const compactRate = number => {
    const absolute = Math.abs(number);
    const [divisor, suffix] = absolute >= 999.5e6 ? [1e9, "G"]
      : absolute >= 999.5e3 ? [1e6, "M"] : [1e3, "K"];
    const scaled = number / divisor;
    return (Math.abs(scaled) >= 10 ? Math.round(scaled).toString() : scaled.toFixed(1).replace(/\.0$/, "")) + suffix;
  };
  const cells = fields.map(([key, label, unit, title]) => {
    const cell = document.createElement("span");
    cell.className = "item";
    cell.dataset.metric = key;
    cell.title = title;
    cell.innerHTML = `<span class="label"></span><span class="reading"><b>—</b><span class="unit"></span></span>`;
    cell.querySelector(".label").textContent = label;
    cell.querySelector(".unit").textContent = unit;
    (groupOf.get(key) || bar).append(cell);
    return { key, cell, value: cell.querySelector("b"), title };
  });
  let disposed = false,
    timer,
    controller,
    generation = 0,
    failures = 0,
    lastGood = null;
  function render(data, { interrupted = false } = {}) {
    const given = !!(data && typeof data === "object");
    if (!given) data = {};
    if (!interrupted) delete bar.dataset.stale;
    const state = engineStatus(data);
    engine.textContent = state.text;
    short.textContent = data.running === true
      ? data.fresh && data.powerState?.mode === "idle" ? "P8"
        : data.fresh ? "运行" : "待采样"
      : data.running === false ? "停止" : "待确认";
    status.dataset.level = state.tone;
    power.textContent = state.power;
    power.classList.toggle("idle", data.running === true && data.powerState?.mode === "idle");
    status.title = [data.profile, state.text, state.power, "GPU / 缓存与请求速度 · 每 1 秒更新（后台页签暂停）",
      data.sampledAt ? "采样：" + new Date(data.sampledAt).toLocaleTimeString() : "等待采样",
      data.running === true && !data.fresh ? "等待新采样，当前吞吐与缓存数据不可用" : "",
      Number.isFinite(data.powerState?.idle_remaining) && data.powerState?.mode === "active"
        ? `距空闲 P8 约 ${Math.max(0, data.powerState.idle_remaining)} 秒` : ""].filter(Boolean).join("\n");
    // Q134-②（主控 2026-12-28 新口径）：GPU 全量显示；探针帧带 gpu_ids 时注「本行使用」卡号，未标记不加注。
    const gpuScopeNote = Array.isArray(data.gpuRowIds) && data.gpuRowIds.length
      ? "\n本行使用 GPU：" + data.gpuRowIds.join("、") + "（其余为宿主其他卡）"
      : "";
    for (const { key, cell, value, title } of cells) {
      const isRate = key === "prefill" || key === "decode";
      const host = data.host && typeof data.host === "object" ? data.host : null;
      const hm = hostSummaryMetrics(host);
      const hostMemPct = hm.hostMem;
      const raw = Object.prototype.hasOwnProperty.call(hm, key) ? hm[key] : data[key];
      const isHost = key === "hostCpu" || key === "hostMem" || key === "hostTemp";
      value.textContent = !Number.isFinite(raw) ? "—"
        : isRate && Math.abs(raw) >= 999.5 ? compactRate(raw)
        : isRate || key === "temperature" || key === "power" || key === "hostTemp" ? String(Math.round(raw))
        : raw.toLocaleString(undefined, {maximumFractionDigits: 1});
      if (Number.isFinite(raw) && Math.abs(raw) < 1e-9) value.dataset.zero = "1";
      else delete value.dataset.zero;
      if (["temperature", "kv", "utilization", "memory", "hostCpu", "hostMem", "hostTemp"].includes(key))
        value.dataset.level = metricLevel(raw, key === "temperature" || key === "hostTemp" ? [60, 75, 85] : [50, 75, 90]);
      else if (!Number.isFinite(raw)) value.dataset.level = "unknown";
      else delete value.dataset.level;
      const fmtHost1 = (v) => Number.isFinite(v) ? (Math.round(v * 10) / 10).toString() : "—";
      const fmtHostGib = (kib) => Number.isFinite(kib) ? (kib / 1048576).toFixed(1) + " GiB" : "—";
      const hostTooltip = host
        ? [
            "主机资源（探针 host 帧）",
            "CPU：" + (host.cpu_model || "—") + " · 使用率 " + (Number.isFinite(host.cpu_usage_pct) ? host.cpu_usage_pct.toFixed(1) + "%" : "—") +
              " · 频率 " + (Number.isFinite(host.cpu_freq_mhz) ? Math.round(host.cpu_freq_mhz) + " MHz" : "—") +
              " · 温度 " + (Number.isFinite(host.cpu_temp_c) ? Math.round(host.cpu_temp_c) + " °C" : "—"),
            "负载：1m " + fmtHost1(host.load1) + " · 5m " + fmtHost1(host.load5) + " · 15m " + fmtHost1(host.load15),
            "内存：已用 " + fmtHostGib(host.mem_used_kib) + " / 总 " + fmtHostGib(host.mem_total_kib) + "（可用 " + fmtHostGib(host.mem_available_kib) + "，占用 " + (hostMemPct == null ? "—" : hostMemPct.toFixed(1) + "%") + "）",
            "Swap：已用 " + fmtHostGib(host.swap_used_kib) + " / 总 " + fmtHostGib(host.swap_total_kib) + " · 运行 " + (Number.isFinite(host.uptime_s) ? (host.uptime_s / 86400).toFixed(1) + " 天" : "—"),
            "主机名：" + (host.hostname || "—") + " · 网络 ↓ " + (Number.isFinite(host.net_rx_kib_s) ? Math.round(host.net_rx_kib_s) + " KiB/s" : "—") + " ↑ " + (Number.isFinite(host.net_tx_kib_s) ? Math.round(host.net_tx_kib_s) + " KiB/s" : "—"),
            Array.isArray(host.disk) && host.disk.length ? "磁盘：" + host.disk.map((d) => `${d.mount || "?"} ${Number.isFinite(Number(d.used_pct)) ? Math.round(Number(d.used_pct)) + "%" : "—"}（${fmtHostGib(Number(d.used_kib))} / ${fmtHostGib(Number(d.total_kib))}）`).join("；") : "磁盘：—",
          ].join("\n")
        : "主机资源：探针未上报 host 帧";
      cell.title =
        title + (isRate && Number.isFinite(raw) ? `\n当前值：${raw} tok/s` : "") +
        (key === "cacheHit" && data.cacheSeconds
          ? `（实际窗口 ${data.cacheSeconds} 秒）`
          : "") +
        // Q134-①：cacheHit 若来自 metrics 累计计数器兜底，标注口径（非 60 秒窗口）。
        (key === "cacheHit" && data.cacheHitScope === "metrics-cumulative"
          ? "（自进程启动累计口径，由引擎指标推导）"
          : "") +
        (isHost ? "\n" + hostTooltip : "");
      if ((key === "temperature" || key === "power") && data.gpus?.length)
        cell.title +=
          "\n" +
          data.gpus
            .map(
              (g) =>
                `GPU ${g.index}: ${g.temp ?? "—"} °C / ${g.power ?? "—"} W`,
            )
            .join("\n") +
          gpuScopeNote;
      if ((key === "utilization" || key === "memory") && data.gpus?.length)
        cell.title += "\n" + data.gpus.map((g) =>
          `GPU ${g.index}: ${Number.isFinite(g[key]) ? g[key].toFixed(1) : "—"}%`
        ).join("\n") + gpuScopeNote;
    }
    // Q115-③：仅当载荷含有效 ssd_kv（探针/后端上报）时显示；否则隐藏不伪造。
    const ssd = data?.ssd_kv;
    const ssdActive = Boolean(
      ssd && typeof ssd === "object" && (
        ssd.active === true ||
        (Number.isFinite(ssd.quota_bytes) && ssd.quota_bytes > 0) ||
        (Number.isFinite(ssd.used_bytes) && ssd.used_bytes > 0) ||
        (Number.isFinite(ssd.restore_bytes_total) && ssd.restore_bytes_total > 0) ||
        (Number.isFinite(ssd.hit_tokens_total) && ssd.hit_tokens_total > 0)
      ),
    );
    ssdCell.hidden = !ssdActive;
    if (ssdActive) {
      ssdValue.textContent = fmtBytesGiB(ssd.used_bytes);
      ssdCell.title =
        "L3 V5 SSD 前缀缓存（探针上报）" +
        (Number.isFinite(ssd.quota_bytes) && ssd.quota_bytes > 0 ? ` · 配额 ${fmtBytesGiB(ssd.quota_bytes)} GiB` : "") +
        (Number.isFinite(ssd.restore_bytes_total) ? ` · 累计恢复 ${fmtBytesGiB(ssd.restore_bytes_total)} GiB` : "") +
        (Number.isFinite(ssd.hit_tokens_total) ? ` · 命中 ${ssd.hit_tokens_total} tok` : "");
    } else {
      ssdValue.textContent = "—";
      ssdCell.title = "";
    }
    try {
      onData?.(given ? data : null);
    } catch {}
  }
  // PANEL-v37（K4）：采样失败时保留上次数据并显式标「采样中断」，自动退避重试（1→2→4→8s）。
  function markInterrupted() {
    if (!lastGood) {
      render();
      return;
    }
    bar.dataset.stale = "1";
    engine.textContent = "采样中断";
    short.textContent = "中断";
    status.dataset.level = "unknown";
    status.title = [lastGood.profile, "采样中断：显示上次采样数据，自动重试中", "GPU / 缓存与请求速度 · 每 1 秒更新（后台页签暂停）"]
      .filter(Boolean).join("\n");
    try {
      onData?.(lastGood, { interrupted: true });
    } catch {}
  }
  async function tick() {
    if (disposed) return;
    const current = generation;
    const active = enabled();
    if (active && !document.hidden) {
      const selected = profile();
      const selectedEngine = typeof engineId === "function" ? engineId() : engineId;
      const request = new AbortController();
      controller = request;
      const timeout = setTimeout(() => request.abort(), REQUEST_TIMEOUT_MS);
      let ok = false;
      try {
        const query = [];
        if (selected) query.push("profile=" + encodeURIComponent(selected));
        if (selectedEngine) query.push("engine=" + encodeURIComponent(selectedEngine));
        const r = await fetch(
          "/console-api/live-summary" + (query.length ? "?" + query.join("&") : ""),
          { cache: "no-store", signal: request.signal },
        );
        if (!r.ok) throw Error("summary unavailable");
        const data = await r.json();
        const sameEngine = (typeof engineId === "function" ? engineId() : engineId) === selectedEngine;
        if (!disposed && current === generation && selected === profile() && sameEngine && enabled()) {
          lastGood = data;
          render(data);
          ok = true;
        }
      } catch {
        if (!disposed && current === generation) markInterrupted();
      } finally {
        clearTimeout(timeout);
      }
      if (ok) failures = 0;
      else if (!disposed && current === generation) failures++;
    } else render();
    if (!disposed && current === generation) {
      const delay = failures > 0 ? BACKOFF_MS[Math.min(failures - 1, BACKOFF_MS.length - 1)] : REFRESH_MS;
      timer = setTimeout(tick, delay);
    }
  }
  function refresh() {
    if (disposed) return;
    generation++;
    failures = 0;
    clearTimeout(timer);
    controller?.abort();
    render();
    void tick();
  }
  // The authenticated page owns visibility. Sampling only changes values.
  render();
  host.hidden = false;
  document.addEventListener("visibilitychange", refresh);
  tick();
  const stop = () => {
    disposed = true;
    generation++;
    clearTimeout(timer);
    controller?.abort();
    document.removeEventListener("visibilitychange", refresh);
  };
  stop.refresh = refresh;
  return stop;
}
