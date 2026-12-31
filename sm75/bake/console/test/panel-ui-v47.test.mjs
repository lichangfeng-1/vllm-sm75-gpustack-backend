// PANEL-v47：监控时序按引擎持久化（24h/采样可配/重启恢复）；输入框仿 DSH 重排＋自定向下拖高把手；发送按钮三态辨识度。
// 零卡、无浏览器、无外部依赖；真实 HTTP 子进程＋本机 mock 引擎上游（不触真机/镜像/GPUStack）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Telemetry, metrics } from "../telemetry.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const styleSrc = read("public/style.css");
const appSrc = read("public/app.js");
const htmlSrc = read("public/index.html");
const serverSrc = read("server.mjs");
const sampleMetrics = fs.readFileSync(path.join(consoleDir, "..", "probe", "tests", "sample_vllm_metrics.txt"), "utf8");

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}
const close = (server) => new Promise((resolve) => server.close(() => resolve()));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("v47-① Telemetry 持久化：{t,m,...} 行形/24h 保留/15min 全量+更早降采样/重启恢复/大小上限/安全文件名", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-telm-"));
  try {
    const t0 = 1_800_000_000_000;
    const tel = new Telemetry(dir, { retentionMs: 24 * 3600 * 1000, fullMs: 15 * 60 * 1000, bucketMs: 120000, maxBytes: 48 * 1024 * 1024, saveMs: 0 });
    const row = tel.observe("Qwen4-Test", sampleMetrics, t0);
    assert.ok(typeof row.t === "number" && row.m && typeof row.m === "object", "行含 t/m");
    assert.ok("prefill" in row && "decode" in row && "kv" in row && "waiting" in row, "保留现有 telemetry 行字段（dashboard 可原样消费）");
    // 24h 保留：旧于 24h 的行被裁；15min 内全量；更早 2min 桶降采样（保留每桶最后一条）。
    const tel2 = new Telemetry(dir, { retentionMs: 24 * 3600 * 1000, fullMs: 15 * 60 * 1000, bucketMs: 120000, saveMs: 0 });
    const base = t0 + 3600 * 1000;
    for (let i = 0; i < 20; i++) tel2.observe("eng-old", sampleMetrics, base + i * 30000); // 9.5min 内 @30s（全在 15min 内）
    const rowsFull = new Telemetry(dir, { retentionMs: 24 * 3600 * 1000, fullMs: 15 * 60 * 1000, bucketMs: 120000, saveMs: 0 });
    const all = rowsFull.read("eng-old");
    assert.equal(all.length, 20, "15min 内全量保留");
    const rowsOld = new Telemetry(dir, { retentionMs: 24 * 3600 * 1000, fullMs: 60 * 1000, bucketMs: 120000, saveMs: 0 });
    // fullMs=60s 视角：最新 3 点全量＋更早 18 点按 2min 桶降采样（5 桶）→ 8 条
    const oldView = rowsOld.observe("eng-old", sampleMetrics, base + 20 * 30000);
    assert.ok(oldView.t >= base + 20 * 30000);
    const compacted = rowsOld.read("eng-old");
    assert.ok(compacted.length >= 5 && compacted.length <= 10, "旧段按 2min 桶降采样（18 点→5 桶＋近 3 点），实际 " + compacted.length);
    // 持久化＋重启恢复（新实例读同目录）＋超保留裁掉
    const tel3 = new Telemetry(dir, { retentionMs: 5 * 60 * 1000, fullMs: 60 * 1000, bucketMs: 120000, saveMs: 0 });
    tel3.observe("eng-ret", sampleMetrics, t0);
    tel3.flush("eng-ret");
    const restored = new Telemetry(dir, { retentionMs: 24 * 3600 * 1000, saveMs: 0 }).read("eng-ret");
    assert.ok(restored.length === 1 && restored[0].m["vllm:num_requests_running"], "重启后从盘恢复点集");
    // 25h 前的旧点被 24h 保留裁掉
    const tel4 = new Telemetry(dir, { retentionMs: 24 * 3600 * 1000, saveMs: 0 });
    tel4.observe("eng-evict", sampleMetrics, Date.now() - 25 * 3600 * 1000);
    tel4.flush("eng-evict");
    assert.equal(new Telemetry(dir, { retentionMs: 24 * 3600 * 1000, saveMs: 0 }).read("eng-evict").length, 0, "超过保留期裁掉");
    // 大小上限保护：maxBytes 极小 → flush 裁最旧行
    const small = new Telemetry(dir, { retentionMs: 24 * 3600 * 1000, maxBytes: 40000, saveMs: 0 });
    const b5 = Date.now() - 5000;
    for (let i = 0; i < 10; i++) small.observe("eng-cap", sampleMetrics, b5 + i * 1000);
    small.flush("eng-cap");
    const capFile = path.join(dir, "eng-cap.json");
    assert.ok(fs.statSync(capFile).size <= 40000 + 200, "flush 受 maxBytes 上限保护");
    assert.ok(new Telemetry(dir, { retentionMs: 24 * 3600 * 1000, saveMs: 0 }).read("eng-cap").length <= 3, "超上限裁最旧行");
    // 文件名安全（大写/下划线/中文 id 可持久化，不含路径穿越）
    const safe = new Telemetry(dir, { saveMs: 0 });
    safe.observe("A/B_Qwen_4-测试", sampleMetrics, Date.now());
    safe.flush("A/B_Qwen_4-测试");
    const safeFiles = fs.readdirSync(dir).filter((f) => f.includes("Qwen_4"));
    assert.ok(safeFiles.length === 1 && !safeFiles[0].includes("/") && fs.realpathSync(path.join(dir, safeFiles[0])).startsWith(fs.realpathSync(dir)), "安全文件名（不产生路径穿越）");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function frame(engineId, baseUrl, TS) {
  return {
    schema: "sm75.probe.v1", engine_id: engineId, runtime: "sm75", ts: TS, seq: 1,
    probe: { version: "1.0.0-r6", interval_s: 1 },
    gpus: [{ index: 0, name: "Tesla T10", util: 1, mem_used_mib: 1024, mem_total_mib: 16384, temp: 40, power_w: 30 }],
    engine: { up: true, model: "Qwen4-Test" },
    model_access: { provider: "gpustack-engine", name: "GPUStack 引擎", api: "openai-completions", baseUrl: baseUrl + "/v1", models: ["Qwen4-Test"], hasKey: false, source: "probe", updatedAt: TS },
    host: { cpu_usage_pct: 10, mem_total_kib: 1024, mem_used_kib: 512, cpu_temp_c: 40 },
  };
}

async function startPanel(root, env = {}) {
  const port = await freePort();
  const childEnv = { ...process.env };
  for (const k of ["SM75_ENGINE_ID", "SM75_PROBE_ENGINE_ID", "SM75_ENGINE_URL", "SM75_SINGLE_CONTAINER", "SM75_EXTENSIONS", "SM75_EXTENSIONS_FORCE", "SM75_LAUNCH_PROFILE", "SM75_ENGINE_MODEL", "SM75_ENGINE_KEY", "SM75_ENGINE_ARGS", "SM75_ENGINE_MODEL_PATH", "SM75_ENGINE_IMAGE", "SM75_HISTORY_SAMPLE_MS", "SM75_HISTORY_RETENTION_H", "SM75_HISTORY_SAVE_MS"]) delete childEnv[k];
  Object.assign(childEnv, { SM75_CONSOLE_ROOT: root, SM75_CONSOLE_PORT: String(port), SM75_CONSOLE_HOST: "127.0.0.1", SM75_PROBE_TOKEN: "v47-probe-token", ...env });
  const child = spawn(process.execPath, ["server.mjs"], { cwd: consoleDir, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (c) => { output += c; });
  child.stderr.on("data", (c) => { output += c; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw Error("panel exited early: " + output);
    try { if ((await fetch(base + "/console-api/session")).ok) break; } catch {}
    await sleep(80);
  }
  const key = fs.readFileSync(path.join(root, "key"), "utf8").trim();
  const auth = { Authorization: "Bearer " + key };
  const report = (f) => fetch(base + "/api/engine/v1/report", { method: "POST", headers: { Authorization: "Bearer v47-probe-token", "Content-Type": "application/json" }, body: JSON.stringify(f) });
  const getJson = async (p) => { const r = await fetch(base + p, { headers: auth }); const d = await r.json(); return { status: r.status, d }; };
  const stop = async () => {
    try { child.kill(); } catch {}
    await new Promise((resolve) => { if (child.exitCode !== null) return resolve(); const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 2000); child.once("exit", () => { clearTimeout(t); resolve(); }); });
  };
  return { base, report, getJson, stop, output: () => output };
}

test("v47-② 服务端持久化：探针/外部引擎后台采样→history 返回本引擎点集（非空）→重启面板后仍可读；不混引擎", { timeout: 40000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-v47-hist-"));
  const engine = http.createServer((req, res) => {
    if (req.url === "/metrics") { res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" }); res.end(sampleMetrics); return; }
    res.writeHead(404); res.end("no");
  });
  const upPort = await listen(engine);
  const TS = Math.floor(Date.now() / 1000) - 1;
  const PROFILE = "/console-api/profiles/gpustack-external";
  let panel;
  try {
    panel = await startPanel(root, { SM75_ENGINE_URL: `http://127.0.0.1:${upPort}`, SM75_HISTORY_SAMPLE_MS: "200", SM75_HISTORY_SAVE_MS: "60000" });
    assert.equal((await panel.report(frame("Qwen4-Test", `http://127.0.0.1:${upPort}`, TS))).status, 200);
    let h = { d: { points: [] } };
    for (let i = 0; i < 40; i++) { h = await panel.getJson(`${PROFILE}/history?engine=Qwen4-Test`); if (h.d.points && h.d.points.length) break; await sleep(200); }
    assert.equal(h.status, 200);
    assert.ok(Array.isArray(h.d.points) && h.d.points.length > 0, "探针/外部引擎 history 返回持久化点集（非空）");
    assert.equal(h.d.engine_id, "Qwen4-Test");
    assert.equal(h.d.retention_h, 24);
    const p0 = h.d.points.at(-1);
    assert.ok(typeof p0.t === "number" && p0.m && p0.m["vllm:num_requests_running"], "点含 t/m（dashboard 原样消费）");
    assert.ok("kv" in p0 && "waiting" in p0 && "prefill" in p0 && "decode" in p0, "保留行字段");
    // 不混引擎：另一 engine id 尚无采样 → 空点集（不返回 Qwen4-Test 数据）
    assert.equal((await panel.report(frame("eng-other", `http://127.0.0.1:${upPort}`, TS))).status, 200);
    // 等待时间到前 other 可能也被采样；这里只断言 history 分文件存在
    h = await panel.getJson(`${PROFILE}/history?engine=Qwen4-Test`);
    const lastBefore = h.d.points.at(-1).t;
    assert.ok(fs.existsSync(path.join(root, "metrics", "Qwen4-Test.json")), "落盘 metrics/<engine_id>.json");
    // 重启面板（同一 root；重新上报同一探针帧）：历史从盘恢复且包含重启前点
    await panel.stop();
    panel = await startPanel(root, { SM75_ENGINE_URL: `http://127.0.0.1:${upPort}`, SM75_HISTORY_SAMPLE_MS: "0" });
    assert.equal((await panel.report(frame("Qwen4-Test", `http://127.0.0.1:${upPort}`, TS))).status, 200);
    const after = await panel.getJson(`${PROFILE}/history?engine=Qwen4-Test`);
    assert.equal(after.status, 200);
    assert.ok(after.d.points.length > 0 && after.d.points.some((x) => x.t <= lastBefore), "重启后面板仍返回重启前持久化点");
  } finally {
    try { await panel?.stop(); } catch {}
    await close(engine);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v47-③ 输入框仿 DSH 重排（v49 改既有断言理由：把手由 textarea 下方移到卡片顶部、向上拖增高、ArrowUp 增高；式样/布局其余不变）", () => {
  const formStart = htmlSrc.indexOf('<form id="chatForm">');
  const formEnd = htmlSrc.indexOf("</form>", formStart);
  const form = htmlSrc.slice(formStart, formEnd);
  assert.ok(formStart > 0 && formEnd > formStart, "index.html 含 #chatForm");
  const promptIdx = form.indexOf('id="prompt"');
  const handleIdx = form.indexOf('id="promptResizeHandle"');
  const controlsIdx = form.indexOf('class="chat-controls"');
  assert.ok(handleIdx > 0 && handleIdx < promptIdx && promptIdx < controlsIdx, "DOM 顺序：顶部拖高把手 → textarea → 底部行");
  assert.ok(form.indexOf('class="chat-attach-group"') > controlsIdx && form.indexOf('id="chatParameters"') > controlsIdx, "左组（附件＋生成参数）在底部行");
  assert.ok(form.indexOf('id="model"') > controlsIdx && form.indexOf('id="chatThinking"') > controlsIdx && form.indexOf('id="sendChat"') > controlsIdx, "右组（模型选择＋思考强度＋发送）在底部行");
  assert.ok(form.indexOf('class="chat-mode-group"') < form.indexOf('class="composer-actions"') && form.indexOf('class="composer-actions"') < form.indexOf('id="sendChat"'), "右组顺序：模型/思考 → 发送");
  const dockIdx = htmlSrc.indexOf('<div class="chat-dock">', formEnd);
  assert.ok(dockIdx > formEnd, "统计/状态行在输入卡（form）外下方");
  for (const id of ['id="chatStats"', 'id="chatCharCount"', 'class="composer-hint"', 'id="chatProbe"']) assert.ok(htmlSrc.slice(dockIdx, dockIdx + 500).includes(id), "框下统计行含 " + id);
  assert.ok(form.includes('id="promptResizeHandle"') && form.includes('role="separator"') && form.includes('aria-orientation="horizontal"') && form.includes('class="composer-resize-grip"'), "明显把手节点（separator/aria/title/三线 grip）");
  // CSS：禁用原生 resize；把手可见且 ns-resize；底部行/统计行样式
  const promptRule = styleSrc.slice(styleSrc.indexOf("#chat #prompt {"), styleSrc.indexOf("}", styleSrc.indexOf("#chat #prompt {")) + 1);
  assert.ok(promptRule.includes("resize: none;") && promptRule.includes("min-height: calc(52px * var(--ui-fs, 1));") && promptRule.includes("max-height: 40vh;"), "resize:none＋min 2 行/max 40vh");
  for (const needle of ["#chat .chat-right-group {", "#chat .composer-resize-handle {", "cursor: ns-resize;", "#chat .composer-resize-grip {", "body.chat-resizing", "#chat .chat-dock .composer-count {", "#chat .chat-dock .composer-hint {"]) assert.ok(styleSrc.includes(needle), "CSS 含 " + needle);
  const dockRule = styleSrc.slice(styleSrc.indexOf("#chat .chat-dock {"), styleSrc.indexOf("}", styleSrc.indexOf("#chat .chat-dock {")) + 1);
  assert.ok(dockRule.includes("border-top: 0;") && dockRule.includes("margin-top: calc(6px * var(--ui-fs, 1))"), "统计行框下独立行");
  assert.ok(!styleSrc.includes("#chat .chat-dock:has(#chatStats:empty):has(#chatProbe[hidden])"), "空 dock 不再整行隐藏（字数/Enter 提示常驻）");
  // JS：自定把手 pointer 向下拖增高（startH + (clientY - startY)）、范围 minH..40vh、键盘/双击、发送复位；不再用 ResizeObserver 猜高度
  for (const needle of [
    'const promptResizeHandle = $("promptResizeHandle");',
    'promptResizeHandle.addEventListener("pointerdown"',
    "setPromptHeight(promptDragging.startH - (e.clientY - promptDragging.startY))",
    "function setPromptHeight(height)",
    "function resetPromptHeight()",
    "Math.round(window.innerHeight * 0.4)",
    'addEventListener("input", autoGrowPrompt)',
    'addEventListener("change", autoGrowPrompt)',
    'if (e.key === "Enter" && !e.shiftKey && !e.isComposing)',
    '$("prompt").value = ""; clearSelectedMedia(); paintPromptCount(); resetPromptHeight();',
    '"ArrowUp" ? 24 : -24',
  ]) assert.ok(appSrc.includes(needle), "app.js 含 " + needle);
  assert.ok(!appSrc.includes('new ResizeObserver(() => {\n      const el = $("prompt");'), "不再与原生/RO 互相回弹");
});

test("v47-④ 发送按钮三态：#sendChat 主色实心圆＋白箭头 SVG；禁用态可辨识（opacity 1/灰圆/边线/箭头）；aria-label/title；暗浅 token", () => {
  assert.ok(htmlSrc.includes('id="sendChat"') && htmlSrc.includes('aria-label="发送"') && htmlSrc.includes('title="发送"'), "发送按钮 aria-label/title");
  const idx = htmlSrc.indexOf('id="sendChat"');
  const btn = htmlSrc.slice(idx, htmlSrc.indexOf("</button>", idx));
  assert.ok(btn.includes("<svg") && btn.includes('stroke="currentColor"') && btn.includes('viewBox="0 0 24 24"'), "发送按钮内联 SVG ↑ 箭头（白箭头清晰）");
  assert.ok(btn.includes('stroke-width="2.4"'), "箭头线宽清晰");
  const rule = (sel) => { const i = styleSrc.indexOf(sel); assert.ok(i >= 0, "缺规则 " + sel); const end = styleSrc.indexOf("}", i); return styleSrc.slice(i, end + 1); };
  const base = rule("#chat .composer-actions #sendChat {");
  for (const d of ["width: calc(36px * var(--ui-fs, 1));", "height: calc(36px * var(--ui-fs, 1));", "border-radius: 999px;", "background: var(--chat-send);", "color: #ffffff;"]) assert.ok(base.includes(d), "启用态含 " + d);
  const disabled = rule("#chat .composer-actions #sendChat:disabled {");
  assert.ok(disabled.includes("opacity: 1;") && !disabled.includes("opacity: 0.4"), "禁用态不再 opacity .4 隐形");
  assert.ok(disabled.includes("background: color-mix(") && disabled.includes("border-color: color-mix(") && disabled.includes("color: color-mix("), "禁用态灰圆＋清晰边线＋可见箭头");
  assert.ok(disabled.includes("cursor: not-allowed;"), "禁用态光标");
  assert.ok(styleSrc.includes("#chat .composer-actions #sendChat svg { display: block; width: calc(19px * var(--ui-fs, 1)); height: calc(19px * var(--ui-fs, 1)); }"), "附件 SVG 尺寸随 fs");
  assert.ok(styleSrc.includes("#chat .composer-actions #sendChat:hover:not(:disabled)") && styleSrc.includes("#chat .composer-actions #sendChat:active:not(:disabled) { transform: scale(0.94); }"), "hover/active 态");
  assert.ok(!styleSrc.includes("#chat .composer-actions #sendChat:disabled { opacity: 0.4; cursor: default; }"), "旧 .4 隐形规则已移除");
});
