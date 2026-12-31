// PANEL-v37（窗口UI-W2-IMPL）单测：host 透传/17 键/null/disk 容忍、metricLevel 复用、engineAutoHintText 4 态、
// 主机格式化（GiB/GHz/uptime/swap=未启用/「—」）、提频常量与退避、banner 选择器、#hostSection 静态断言。
// 零卡、无浏览器、无外部依赖。改既有断言（header-layout/panel-ui-w1）已写理由见对应测试说明。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeHost, liveSummaryFromProbe } from "../probe-summary.mjs";
import { metricLevel, REFRESH_MS, REQUEST_TIMEOUT_MS, BACKOFF_MS } from "../public/live-summary.js";
import { applySpeedtestPage, speedtestTargetDefaults } from "../original-tests.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const styleSrc = read("public/style.css");
const appSrc = read("public/app.js");
const summarySrc = read("public/live-summary.js");
const origSrc = read("original-tests.mjs");

// app.js 顶层纯函数导出（Node 无 DOM；模式同 header-layout.test.mjs）。
if (!globalThis.document) globalThis.document = { getElementById: () => null };
const appModule = await import("../public/app.js");
const {
  engineAutoHintText,
  formatHostPct, formatHostGib, formatHostFreq, formatHostTemp, formatHostUptime,
  formatHostLoad, formatHostSwap, formatHostNet, formatHostDisk, hostMemorySummary,
} = appModule;

const HOST13 = {
  cpu_model: "AMD EPYC 7402 24-Core Processor",
  cpu_freq_mhz: 2405.2,
  cpu_usage_pct: 38.6,
  load1: 3.29, load5: 2.8, load15: 2.5,
  mem_total_kib: 263785888, mem_used_kib: 63846856, mem_available_kib: 199939032,
  swap_total_kib: 0, swap_used_kib: 0,
  uptime_s: 875567.3, cpu_temp_c: 46.5,
};
const frameWithHost = (host) => ({
  ts: 1798483200, engine: { up: true, prefill_tps: 1200, decode_tps: 94, kv_cache_pct: 12 },
  gpus: [{ index: 0, temp: 62, power_w: 64, util: 47, mem_used_mib: 6000, mem_total_mib: 15929 }],
  host,
});

test("w2-① liveSummaryFromProbe 透传 host：r6 13 键原样、缺失/非对象→null、A114 4 键容忍", () => {
  const full = liveSummaryFromProbe(frameWithHost(HOST13), { stale: false });
  assert.ok(full.host && typeof full.host === "object", "帧带 host → 透传 host 对象");
  assert.equal(full.host.cpu_model, HOST13.cpu_model);
  assert.equal(full.host.cpu_usage_pct, 38.6);
  assert.equal(full.host.mem_total_kib, 263785888);
  assert.equal(full.host.uptime_s, 875567.3);
  assert.equal(full.host.cpu_temp_c, 46.5);
  assert.equal(full.host.swap_total_kib, 0, "swap total=0 保留 0（非 null）");
  assert.equal(full.host.hostname, null, "A114 hostname 未上报 → null");
  assert.equal(full.host.net_rx_kib_s, null);
  assert.equal(full.host.net_tx_kib_s, null);
  assert.equal(full.host.disk, null, "disk 未上报 → null");
  // 首帧 cpu_usage_pct=null 容忍（不抛不伪造）
  const first = liveSummaryFromProbe(frameWithHost({ ...HOST13, cpu_usage_pct: null }), { stale: false });
  assert.equal(first.host.cpu_usage_pct, null);
  assert.equal(first.host.cpu_model, HOST13.cpu_model);
  // 无 host / host 非对象 / 无帧 → host null
  assert.equal(liveSummaryFromProbe(frameWithHost(undefined), { stale: false }).host, null);
  assert.equal(liveSummaryFromProbe(frameWithHost("bad"), { stale: false }).host, null);
  assert.equal(liveSummaryFromProbe(frameWithHost([1, 2]), { stale: false }).host, null);
  assert.equal(liveSummaryFromProbe(null, { stale: true }).host, null);
  // stale 帧仍透传 host（前端按 fresh 标「数据滞后」，不清空）
  const staleFrame = liveSummaryFromProbe(frameWithHost(HOST13), { stale: true });
  assert.equal(staleFrame.fresh, false);
  assert.equal(staleFrame.host.cpu_usage_pct, 38.6, "stale 时 host 保留，由 fresh 控制展示态");
  // 既有字段不回归
  assert.equal(full.fresh, true);
  assert.equal(full.temperature, 62);
  assert.equal(full.utilization, 47);
});

test("w2-② normalizeHost：17 键白名单、Number.isFinite 守卫、disk 数组归一、非对象→null", () => {
  const raw = {
    ...HOST13,
    cpu_usage_pct: "38.6", cpu_temp_c: NaN, load5: Infinity,
    hostname: "sm75-host", net_rx_kib_s: 512.5, net_tx_kib_s: 12,
    disk: [
      { mount: "/", total: 1000, used: 720, avail: 280, used_pct: 72 },
      "bad", null, { mount: "/data", total_kib: 2000, used_kib: 410, avail_kib: 1590, used_pct: 20.5 },
    ],
    evil: "dropped",
  };
  const h = normalizeHost(raw);
  assert.equal(h.cpu_usage_pct, null, "字符串数值 → null（只认 Number.isFinite）");
  assert.equal(h.cpu_temp_c, null);
  assert.equal(h.load5, null);
  assert.equal(h.load1, 3.29);
  assert.equal(h.hostname, "sm75-host");
  assert.equal(h.net_rx_kib_s, 512.5);
  assert.equal(h.net_tx_kib_s, 12);
  assert.ok(!("evil" in h), "白名单外键不进入透传对象");
  assert.equal(h.disk.length, 2, "非对象/空项被过滤");
  assert.deepEqual(h.disk[0], { mount: "/", total_kib: 1000, used_kib: 720, avail_kib: 280, used_pct: 72 }, "total/used/avail 别名归一为 *_kib");
  assert.equal(h.disk[1].used_pct, 20.5);
  // 非数组 disk → null；缺 cpu_model/hostname → null
  assert.equal(normalizeHost({ disk: { mount: "/" } }).disk, null);
  const empty = normalizeHost({});
  assert.equal(empty.cpu_model, null);
  assert.equal(empty.hostname, null);
  assert.equal(empty.mem_total_kib, null);
  assert.equal(empty.disk, null);
  assert.equal(normalizeHost(null), null);
  assert.equal(normalizeHost(undefined), null);
});

test("w2-③ metricLevel 复用：CPU/内存阈值 [50,75,90] 4 档＋unknown", () => {
  assert.equal(metricLevel(null, [50, 75, 90]), "unknown");
  assert.equal(metricLevel(0, [50, 75, 90]), "low");
  assert.equal(metricLevel(49.9, [50, 75, 90]), "low");
  assert.equal(metricLevel(50, [50, 75, 90]), "medium");
  assert.equal(metricLevel(75, [50, 75, 90]), "elevated");
  assert.equal(metricLevel(90, [50, 75, 90]), "high");
  assert.ok(appSrc.includes('gpuLevel(usage, [50, 75, 90])') && appSrc.includes('gpuLevel(memPct, [50, 75, 90])'), "host 卡阈值与 live-summary metricLevel 同源（gpuLevel=metricLevel）");
});

test("w2-④ engineAutoHintText 4 态：在线/离线(meta)/离线(列表行或缺失)/无快照＋别名与去重", () => {
  const snap = { engineId: "eng-1", text: "监控跟随默认卡：RT-021（端口 40000） → eng-1" };
  const onlineRow = { engine_id: "eng-1", stale: false, online: true };
  const staleRow = { engine_id: "eng-1", stale: true, online: false };
  // 1) 在线 meta 同 id → 原快照文案
  assert.equal(engineAutoHintText(snap, [onlineRow], onlineRow), snap.text);
  assert.equal(engineAutoHintText(snap, [onlineRow], { ...onlineRow, online: false }), "监控引擎已离线/过期：eng-1（可手动选择）", "online:false 判离线（即使 stale 缺省）");
  assert.equal(engineAutoHintText(snap, [onlineRow], { ...onlineRow, stale: true }), "监控引擎已离线/过期：eng-1（可手动选择）", "stale:true 判离线");
  // 2) meta 非本引擎（或 null）→ 用列表行判定
  assert.equal(engineAutoHintText(snap, [staleRow], null), "监控引擎已离线/过期：eng-1（可手动选择）");
  assert.equal(engineAutoHintText(snap, [onlineRow], { engine_id: "other" }), snap.text);
  // 3) 列表无同 id 行且无 meta → 离线
  assert.equal(engineAutoHintText(snap, [], null, { "eng-1": "RT-Qwen4-021" }), "监控引擎已离线/过期：RT-Qwen4-021（可手动选择）", "别名优先");
  // 4) 无快照/无 engineId → 空串（不渲染）
  assert.equal(engineAutoHintText(null, [onlineRow], onlineRow), "");
  assert.equal(engineAutoHintText({ engineId: "", text: "x" }, [onlineRow], onlineRow), "");
  // 已含「可手动选择」不重复追加
  const dup = engineAutoHintText({ engineId: "e", text: "x" }, [], null);
  assert.equal((dup.match(/可手动选择/g) || []).length, 1, "「（可手动选择）」只追加一次");
  // 源码接线：syncEngineAutoHintState 走纯函数
  assert.ok(appSrc.includes("setEngineAutoHint(engineAutoHintText(engineAutoHintSnapshot, engineList, meta, engineAliases));"));
});

test("w2-⑤ 主机指标格式化纯函数：GiB/GHz/°C/uptime/负载/swap/网络/磁盘/内存摘要＋null→「—」", () => {
  assert.equal(formatHostPct(38.64), "38.6");
  assert.equal(formatHostPct(null), "—");
  assert.equal(formatHostGib(63846856), "60.9");
  assert.equal(formatHostGib(263785888), "251.6");
  assert.equal(formatHostGib(null), "—");
  assert.equal(formatHostGib(-1), "—");
  assert.equal(formatHostFreq(2405.2), "2.41 GHz");
  assert.equal(formatHostFreq(800), "800 MHz");
  assert.equal(formatHostFreq(0), "—");
  assert.equal(formatHostFreq(null), "—");
  assert.equal(formatHostTemp(46.5), "46.5 °C");
  assert.equal(formatHostTemp(null), "—");
  assert.equal(formatHostUptime(875567.3), "10天 3小时");
  assert.equal(formatHostUptime(3725), "1小时02分");
  assert.equal(formatHostUptime(125), "2分05秒");
  assert.equal(formatHostUptime(42), "42秒");
  assert.equal(formatHostUptime(null), "—");
  assert.equal(formatHostUptime(-5), "—");
  assert.equal(formatHostLoad({ load1: 3.29, load5: 2.8, load15: 2.5 }), "3.29 / 2.80 / 2.50");
  assert.equal(formatHostLoad({ load1: 3.29, load5: null, load15: undefined }), "3.29 / — / —");
  assert.equal(formatHostLoad(null), "— / — / —");
  assert.equal(formatHostSwap({ swap_total_kib: 0, swap_used_kib: 0 }), "未启用");
  assert.equal(formatHostSwap({ swap_total_kib: 8388608, swap_used_kib: 1048576 }), "1.0 / 8.0 GiB");
  assert.equal(formatHostSwap({ swap_total_kib: null, swap_used_kib: null }), "—");
  assert.equal(formatHostSwap({}), "—");
  assert.equal(formatHostNet(512), "512 KiB/s");
  assert.equal(formatHostNet(1536), "1.5 MiB/s");
  assert.equal(formatHostNet(0), "0 KiB/s");
  assert.equal(formatHostNet(null), "—");
  assert.equal(formatHostDisk([{ mount: "/", used_kib: 100, total_kib: 200 }, { mount: "/data", used_kib: 90, total_kib: 100 }]), "/data 90%", "取最高占用挂载单格");
  assert.equal(formatHostDisk([{ mount: "/", used_kib: 1, total_kib: 4 }]), "/ 25%", "缺 used_pct 时由 used/total 推");
  assert.equal(formatHostDisk([]), "—");
  assert.equal(formatHostDisk(null), "—");
  assert.equal(formatHostDisk(["x", { mount: "/" }]), "—");
  const mem = hostMemorySummary({ mem_total_kib: 263785888, mem_available_kib: 199939032 });
  assert.equal(Math.round(mem.used), 263785888 - 199939032, "used 缺失时 total−available 兜底");
  assert.ok(mem.pct > 24 && mem.pct < 25);
  assert.equal(hostMemorySummary({ mem_total_kib: 0, mem_available_kib: 10 }).pct, null);
  assert.equal(hostMemorySummary(null), null);
});

test("w2-⑥ #hostSection 静态断言：3 卡结构/待探针增补/数据滞后/采样中断/切引擎清缓冲/PDL-1 token 零新增裸 hex", () => {
  for (const needle of [
    'section.id = "hostSection"',
    'section.setAttribute("aria-label", "主机资源")',
    'liveView.insertBefore(section, overview)',
    'data-host="cpu"', 'data-host="mem"', 'data-host="sys"',
    '<h3>处理器</h3>', '<h3>内存</h3>', '<h3>系统与网络</h3>',
    '待探针增补（A114）',
    '数据滞后', '采样中断', '在线采样 · 1s', '等待采样',
    '首帧无采样（/proc/stat 需两次 tick 差值）',
    'MemAvailable 口径（含缓存可回收）；used = total − available',
    'hostHistory.cpu.length = 0;',
    'hostHistory.mem.length = 0;',
    'onData: (data, meta) => renderHostCards(data, meta)',
    'const HOST_HISTORY_MAX = 60;',
  ]) {
    assert.ok(appSrc.includes(needle) || summarySrc.includes(needle), "app.js/live-summary.js 应含 " + needle);
  }
  // 切引擎清缓冲与 gpuHistory 同点（applyEngineSwitch）
  const sw = appSrc.slice(appSrc.indexOf("async function applyEngineSwitch()"), appSrc.indexOf("async function applyEngineSwitch()") + 600);
  assert.ok(sw.includes("gpuHistory.clear();") && sw.includes("hostHistory.cpu.length = 0;"), "applyEngineSwitch 同点清主机缓冲");
  // host 段 CSS：PDL-1 token + 随 --ui-fs；零新增裸 hex（#rrggbb / #rgb）
  const marker = "PANEL-v37（窗口UI-W2-IMPL/Q192/K3）";
  const hostCss = styleSrc.slice(styleSrc.indexOf(marker));
  assert.ok(hostCss.length > 500, "style.css 含 PANEL-v37 主机资源段");
  for (const decl of ["var(--card)", "var(--line)", "var(--r-lg, 12px)", "var(--muted)", "var(--gpu-low)", "calc(300px * var(--ui-fs, 1))", "repeat(auto-fit, minmax(min(100%", "white-space: nowrap", "tabular-nums"]) {
    assert.ok(hostCss.includes(decl), "host CSS 应含 " + decl);
  }
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(hostCss), "host CSS 不得新增裸 hex 色值");
});

test("w2-⑦ 恢复 speedtest 原页上半截：不再隐藏 #langToggle/黄色横幅/Leaderboard/benchmark-notice；仍隐藏手填 API 输入", () => {
  const defaults = speedtestTargetDefaults({ available: true, api: "openai-completions", baseUrl: "http://10.0.0.5:40000/v1", model: "m1", apiKey: "sk-1", note: "n" }, "m-arg");
  const speedHtml = "<html><head><title>t</title></head><body><div class=\"container\"><h1>大模型 Prefill &amp; Decode 性能测试工具<button id=\"langToggle\">English</button></h1><div style=\"background: #fffbf0\">banner <a href=\"LLM_Speed_Test_v3_Leaderboard.html\">查看测速排行榜</a></div><div class=\"api-selector\"></div><div id=\"apiDescription\"></div></div><input id=\"backendUrl\" value=\"\"><input id=\"apiUrl\"><input id=\"apiKey\"><input id=\"modelName\"></body></html>";
  const out = applySpeedtestPage(speedHtml, defaults, { prefix: "/bench-app/speedtest", engine: "" });
  for (const sel of ["body:has(#backendUrl) #langToggle", 'body:has(#backendUrl) .container>div[style*="fffbf0"]', "body:has(#backendUrl) .container>div[data-sm75-benchmark-notice]", 'body:has(#backendUrl) a[href*="Leaderboard"]']) {
    assert.ok(!out.includes(sel), "原页上半截不再被隐藏：" + sel);
  }
  assert.ok(!out.includes(".api-selector,#apiDescription"), "不再隐藏 .api-selector/#apiDescription");
  assert.ok(out.includes(".form-group:has(#apiUrl)") && out.includes(".form-group:has(#apiKey)") && out.includes(".form-group:has(#modelName)"), "手填 API 输入区仍隐藏");
  assert.ok(out.includes("body:has(#backendUrl) .container{max-width:100%!important"), "壳布局样式保留（container 100%）");
  assert.ok(out.includes("body h1{font-size:calc(18px*var(--ui-fs,1))!important"), "h1 走共享 18px*fs 层级");
  assert.ok(origSrc.includes("data-sm75-target-error"), "目标不可用红条用另一属性，不受影响（不误伤）");
});

test("w2-⑧ 提频设计常量与退避接线：REFRESH_MS=1000/超时 2500/退避 1-2-4-8s/单飞行/失败保留标采样中断/refreshTimer 5000 分频", () => {
  assert.equal(REFRESH_MS, 1000);
  assert.equal(REQUEST_TIMEOUT_MS, 2500);
  assert.deepEqual(BACKOFF_MS, [1000, 2000, 4000, 8000]);
  for (const needle of [
    "export const REFRESH_MS = 1000;",
    "export const REQUEST_TIMEOUT_MS = 2500;",
    "export const BACKOFF_MS = [1000, 2000, 4000, 8000];",
    "setTimeout(tick, delay)",
    "const delay = failures > 0 ? BACKOFF_MS[Math.min(failures - 1, BACKOFF_MS.length - 1)] : REFRESH_MS;",
    'bar.dataset.stale = "1";',
    'engine.textContent = "采样中断";',
    "function markInterrupted()",
    "lastGood = data;",
    "每 1 秒更新（后台页签暂停）",
    "onData?.(given ? data : null);",
  ]) {
    assert.ok(summarySrc.includes(needle), "live-summary.js 应含 " + needle);
  }
  assert.ok(!summarySrc.includes("setTimeout(tick, 5000)"), "不再有 5000ms 轮询字面量");
  assert.ok(!summarySrc.includes("每 5 秒更新"), "title 不再写每 5 秒更新");
  assert.ok(!summarySrc.includes("setTimeout(() => request.abort(), 4000)"), "请求超时改 2500ms");
  // 分频：app.js refreshTimer 保持 5000；mountLiveSummary 挂 onData
  const timerLine = appSrc.slice(appSrc.indexOf("const refreshTimer = setInterval"), appSrc.indexOf("const refreshTimer = setInterval") + 1200);
  assert.ok(timerLine.includes("}, 5000);"), "app.js refreshTimer 保持 5000ms（分频 1s/5s）");
  assert.ok(appSrc.includes("document.hidden") || summarySrc.includes("document.hidden"), "document.hidden 暂停保留（live-summary.js）");
  // v45：hardwareStamp 改 0.5s 口径（独立 500ms hardwareTimer；refreshTimer 仍 5000 分频）
  assert.ok(appSrc.includes('"每 0.5 秒更新 · "'), "hardwareStamp 0.5s 口径（v45）");
  assert.ok(appSrc.includes("const hardwareTimer = setInterval") && appSrc.includes("}, 500);"), "独立 500ms hardwareTimer");
});
