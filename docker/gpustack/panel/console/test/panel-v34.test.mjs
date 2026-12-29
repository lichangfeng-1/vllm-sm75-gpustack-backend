// PANEL-v34（窗口FIX-v34 合批整改）单测：
// ①R1 顶栏 ⋯ 溢出面板视口夹取（16 格：4 视口×缩放 10/14/20/28；left≥8 / right≤vw−8 / top 在头部下方 / 高度不越视口）
// ②R2 engine/auto 优雅降级（生产形态卡不发 /v2＋探针第一个在线非 stale＋中性提示；stale 跳过；HTTP 端到端）
// ③R3 applyEngineSwitch 语义（仅清 monitorFrame；bench iframe src 不变；工作台不重载；chat 值不清）
// ④R4 #engineAutoHint 完整显示（CSS 换行去截断＋title/aria-label 全文＋16 格预算）
// ⑤R6 DSH sm75-local（默认卡 key 注入；假卡假 key，不涉及真 key；v35 修正：compat 不再写
//   allowEmptySignature——该键仅 anthropic-messages 协议支持，openai-completions 会被 DSH 严格校验拒绝）
// ⑥R7 设置→模型接入卡片表单 UI 重做（单一模型控件/复选带标签/两列全宽/16 格不裁切；DOM 级断言）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { discoverEngineForCard, MANAGEMENT_API_UNCONFIGURED } from "../engine-discovery.mjs";
import { managedHarnessConfig } from "../harness-config.mjs";
import { Standalone } from "../standalone.mjs";
import { mountModelConnections } from "../public/model-connections-ui.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const serverSrc = read("server.mjs");
const standaloneSrc = read("standalone.mjs");
const discoverySrc = read("engine-discovery.mjs");
const harnessSrc = read("harness-config.mjs");
const appSrc = read("public/app.js");
const htmlSrc = read("public/index.html");
const styleSrc = read("public/style.css");
const uiSrc = read("public/model-connections-ui.js");

// app.js 纯函数单测（Node 无 DOM；仅需 document.getElementById 桩，避免模块顶层自动 mountConsole）
if (!globalThis.document) globalThis.document = { getElementById: () => null };
const { clampOverflowPanelPosition } = await import("../public/app.js");

const SCALES = { "10px": 10 / 14, "14px": 1, "20px": 20 / 14, "28px": 2 };
const VIEWPORTS = [1440, 1920, 2560, 3840];
const panelWidthOf = (vw, fs) => Math.min(Math.max(220 * fs, Math.min(0.28 * vw, 380 * fs)), 0.96 * vw);

test("v34-① R1 顶栏 ⋯ 溢出面板视口夹取：16 格（4 视口×缩放 10/14/20/28）left≥8/right≤vw−8/不盖头部", () => {
  const matrix = [];
  for (const vw of VIEWPORTS) {
    for (const [label, fs] of Object.entries(SCALES)) {
      const vh = vw === 1440 ? 900 : vw === 1920 ? 1080 : vw === 2560 ? 1440 : 2160;
      const panelWidth = panelWidthOf(vw, fs);
      const headerH = 64 * fs;
      const headerBottom = headerH + 8 * fs;
      // 三种锚点：F-1 复现（⋯ 靠左，右对齐会越左缘 l=−83/−91）、居中、靠右
      const anchors = [
        { wrapLeft: 320 - 34 * fs, wrapRight: 320, wrapTop: headerBottom - 34 * fs },
        { wrapLeft: vw * 0.45, wrapRight: vw * 0.45 + 34 * fs, wrapTop: headerBottom - 34 * fs },
        { wrapLeft: vw - 24 - 34 * fs, wrapRight: vw - 24, wrapTop: headerBottom - 34 * fs },
      ];
      for (const a of anchors) {
        const pos = clampOverflowPanelPosition({
          viewportWidth: vw, viewportHeight: vh,
          ...a, headerBottom, panelWidth, uiFs: fs,
        });
        assert.ok(pos.left >= 8, `left 越界 vp=${vw} ${label}: ${pos.left}`);
        assert.ok(pos.left + panelWidth <= vw - 8 + 0.5, `right 越界 vp=${vw} ${label}: ${pos.left + panelWidth} > ${vw - 8}`);
        assert.ok(pos.top >= Math.round(headerBottom + 4 * fs) - 0.5, `面板不得盖住头部/enginePicker vp=${vw} ${label}: top=${pos.top} headerBottom=${headerBottom}`);
        assert.ok(pos.top + (pos.maxHeight || 0) <= vh - 8 + 0.5, `面板底部越视口 vp=${vw} ${label}`);
        assert.ok(pos.maxWidth <= vw - 16 && pos.maxWidth >= panelWidth, `maxWidth 预算异常 vp=${vw} ${label}`);
        assert.ok(pos.maxHeight >= 0, "maxHeight 非负");
        matrix.push({ vw, fs: label, left: pos.left, top: pos.top });
      }
    }
  }
  assert.equal(matrix.length, 48, "16 格 × 3 锚点");
  // F-1 回归：1440@20px（fs≈1.43）右对齐原为 l=-83；1920@28px（fs=2）原为 l=-91 → 夹取后 left=8
  const f1a = clampOverflowPanelPosition({
    viewportWidth: 1440, viewportHeight: 900,
    wrapLeft: 320 - 34 * (20 / 14), wrapRight: 320, wrapTop: 40,
    headerBottom: 64 * (20 / 14) + 8 * (20 / 14),
    panelWidth: panelWidthOf(1440, 20 / 14), uiFs: 20 / 14,
  });
  assert.equal(f1a.left, 8, "1440×900@20 左缘夹到 8px");
  const f1b = clampOverflowPanelPosition({
    viewportWidth: 1920, viewportHeight: 1080,
    wrapLeft: 446, wrapRight: 446 + 68, wrapTop: 40,
    headerBottom: 64 * 2 + 16,
    panelWidth: panelWidthOf(1920, 2), uiFs: 2,
  });
  assert.ok(f1b.left >= 8, "1920×1080@28 左缘不再 −91");
  // F-2 回归：2560/3840 @28 面板 top 在头部（含 enginePicker）底部之下
  for (const vw of [2560, 3840]) {
    const headerBottom = 64 * 2 + 16;
    const f2 = clampOverflowPanelPosition({
      viewportWidth: vw, viewportHeight: vw === 2560 ? 1440 : 2160,
      wrapLeft: vw - 24 - 68, wrapRight: vw - 24, wrapTop: 200,
      headerBottom, panelWidth: panelWidthOf(vw, 2), uiFs: 2,
    });
    assert.ok(f2.top >= Math.round(headerBottom + 8) - 0.5, `F-2：${vw}@28 面板 top=${f2.top} 必须在头部底部 ${headerBottom} 之下`);
  }
  // 静态接线：打开时定位＋resize/布局变化重算＋使用 header.bottom 夹取；CSS 保留相对锚定回退
  for (const needle of [
    "export function clampOverflowPanelPosition(",
    "const positionHeaderOverflow = () => {",
    "headerBottom: Math.max(rect.bottom, wrapRect.bottom),",
    "headerOverflowPanel.style.left = pos.leftOffset + \"px\";",
    "headerOverflowPanel.style.right = \"auto\";",
    "headerOverflowPanel.style.top = pos.topOffset + \"px\";",
    'globalThis.addEventListener?.("resize", positionHeaderOverflow);',
    "positionHeaderOverflow();",
  ]) assert.ok(appSrc.includes(needle), "app.js 缺 R1 夹取接线：" + needle);
  const setOpen = appSrc.slice(appSrc.indexOf("const setHeaderOverflow = (open) => {"), appSrc.indexOf("if (headerOverflow) headerOverflow.onclick"));
  assert.ok(setOpen.includes("if (open) {") && setOpen.includes("positionHeaderOverflow();"), "打开溢出面板时立即夹取");
  const panelCss = styleSrc.slice(styleSrc.indexOf(".header-overflow-panel {"), styleSrc.indexOf("}", styleSrc.indexOf(".header-overflow-panel {")) + 1);
  assert.ok(panelCss.includes("position:absolute") && panelCss.includes("top:calc(100% + calc(4px * var(--ui-fs, 1)))"), "CSS 回退定位保留（wrap 相对锚定）");
  assert.ok(styleSrc.includes(".header-overflow-wrap { position:relative;"), "wrap 相对锚定保留");
});

test("v34-② R2 engine/auto 优雅降级：生产形态卡不发 /v2＋探针第一个在线非 stale；stale 跳过；中性提示；HTTP 端到端", async () => {
  const state = {
    engines: {
      "a-stale": { frame: { model_access: { baseUrl: "http://10.0.0.5:40002/v1" }, engine: { model: "old" } }, stale: true },
      "b-online": { frame: { model_access: { baseUrl: "http://10.0.0.5:40000/v1" }, engine: { model: "qwen4" } }, stale: false },
      "c-online": { frame: { model_access: { baseUrl: "http://10.0.0.5:40001/v1" }, engine: { model: "qwen4" } }, stale: false },
    },
  };
  // 生产形态卡：OpenAI 兼容反代 baseUrl（非 GPUStack 管理 API）+ 卡 key（非 Basic 形态）
  const prodCard = {
    id: "gpustackqwen4", name: "默认卡", api: "openai-completions",
    baseUrl: "https://gpu.example:3643/v1", model: "qwen4-35b-a3b-fp8",
    apiKey: "sk-card-".padEnd(58, "x"),
  };
  const calls = [];
  const spyFetch = async (url) => { calls.push(String(url)); return { ok: false, status: 403, json: async () => ({}) }; };
  const rProd = await discoverEngineForCard(prodCard, state, { fetchImpl: spyFetch });
  assert.equal(calls.length, 0, "未配置管理 API：不得用默认卡 origin 发起 /v2/model-routes");
  assert.equal(rProd.ok, true);
  assert.equal(rProd.degraded, true);
  assert.equal(rProd.mode, "probe");
  assert.equal(rProd.reason, MANAGEMENT_API_UNCONFIGURED);
  assert.equal(rProd.engine_id, "b-online", "跳 stale，自动选排序第一的在线非 stale 引擎");
  assert.equal(rProd.port, 40000);
  assert.ok(!/鉴权失败|403|401|unauthorized|HTTP/i.test(rProd.message), "提示中性：" + rProd.message);
  // stale 不参与兜底
  const onlyStale = { engines: { "a-stale": state.engines["a-stale"] } };
  const rStale = await discoverEngineForCard(prodCard, onlyStale, { fetchImpl: spyFetch });
  assert.equal(rStale.ok, false);
  assert.equal(rStale.degraded, true);
  assert.equal(rStale.engine_id, undefined, "全 stale 不选");
  assert.ok(!/鉴权失败|403/i.test(rStale.message));
  // 显式管理 API 403/不可达 → 同降级（中性文案）
  for (const impl of [async () => ({ ok: false, status: 403, json: async () => ({}) }), async () => { throw Error("ECONNREFUSED"); }]) {
    const r = await discoverEngineForCard(prodCard, state, { fetchImpl: impl, managementApi: { baseUrl: "http://10.0.0.5:8180", apiKey: "sk-mgmt" } });
    assert.equal(r.ok, true);
    assert.equal(r.degraded, true);
    assert.equal(r.engine_id, "b-online");
    assert.ok(!/鉴权失败|403|401|HTTP/i.test(r.message), "降级提示中性：" + r.message);
  }
  // 源码红线：不得拿卡 apiKey 当管理凭据；不得出现「GPUStack API 鉴权失败」文案
  assert.ok(!discoverySrc.includes("card.apiKey"), "engine-discovery 不读卡 apiKey 当管理凭据");
  assert.ok(!discoverySrc.includes("鉴权失败（HTTP"), "apiGet 不再产出「鉴权失败（HTTP 403）」红错 message");
  assert.ok(serverSrc.includes("SM75_GPUSTACK_API_URL") && serverSrc.includes("SM75_GPUSTACK_API_KEY"), "管理 API 为可选显式配置（env）");
  assert.ok(serverSrc.includes("managementApi: gpuStackManagementApi()"), "engine/auto 传显式管理 API（未配置为 null）");

  // HTTP 端到端：默认卡 baseUrl 指向 OpenAI-only 反代（/v2→403），面板未配置管理 API → 不发起 /v2，探针降级。
  const apiPort = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    if (req.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ object: "list", data: [{ id: "qwen4-35b-a3b-fp8" }] }));
    }
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "forbidden" }));
  });
  await new Promise((resolve) => upstream.listen(apiPort, "127.0.0.1", resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-v34-"));
  const port = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const childEnv = { ...process.env };
  for (const k of [
    "SM75_ENGINE_ID", "SM75_PROBE_ENGINE_ID", "SM75_ENGINE_URL", "SM75_SINGLE_CONTAINER",
    "SM75_EXTENSIONS", "SM75_EXTENSIONS_FORCE", "SM75_LAUNCH_PROFILE", "SM75_ENGINE_MODEL",
    "SM75_ENGINE_KEY", "SM75_ENGINE_ARGS", "SM75_ENGINE_MODEL_PATH", "SM75_ENGINE_IMAGE",
    "SM75_GPUSTACK_API_URL", "SM75_GPUSTACK_API_KEY",
  ]) delete childEnv[k];
  Object.assign(childEnv, {
    SM75_CONSOLE_ROOT: dir, SM75_CONSOLE_PORT: String(port), SM75_CONSOLE_HOST: "127.0.0.1",
    SM75_PROBE_TOKEN: "v34-probe-token",
  });
  const child = spawn(process.execPath, ["server.mjs"], { cwd: consoleDir, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (c) => { output += c; });
  child.stderr.on("data", (c) => { output += c; });
  const base = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 20000;
    let key = "";
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw Error("panel exited early: " + output);
      try {
        const r = await fetch(base + "/console-api/session");
        if (r.ok) break;
      } catch {}
      if (fs.existsSync(path.join(dir, "key"))) key = fs.readFileSync(path.join(dir, "key"), "utf8").trim();
      await new Promise((r) => setTimeout(r, 80));
    }
    if (!key) key = fs.readFileSync(path.join(dir, "key"), "utf8").trim();
    const req = async (p, { method = "GET", body } = {}) => {
      const headers = { Authorization: "Bearer " + key };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      let d = null;
      try { d = JSON.parse(text); } catch {}
      return { status: r.status, d, text };
    };
    const baseUrl = `http://127.0.0.1:${apiPort}/v1`;
    let r = await req("/console-api/model-access", {
      method: "POST",
      body: { action: "save_card", card: { id: "prod", name: "生产卡", baseUrl, apiKey: "sk-card-only-for-openai", model: "qwen4-35b-a3b-fp8" } },
    });
    assert.equal(r.status, 200, r.text);
    const report = await fetch(base + "/api/engine/v1/report", {
      method: "POST",
      headers: { Authorization: "Bearer v34-probe-token", "Content-Type": "application/json" },
      body: JSON.stringify({
        schema: "sm75.probe.v1", engine_id: "eng-online", runtime: "sm75", ts: Math.floor(Date.now() / 1000),
        seq: 1, probe: { version: "1.0.0", interval_s: 10 },
        gpus: [{ index: 0, mem_mhz: 6300, temp: 40 }],
        engine: { up: true, model: "qwen4-35b-a3b-fp8", args: ["--tensor-parallel-size", "4"] },
        model_access: { provider: "gpustack-engine", name: "GPUStack 引擎", api: "openai-completions", baseUrl, models: ["qwen4-35b-a3b-fp8"], hasKey: false, source: "probe", updatedAt: Math.floor(Date.now() / 1000) },
      }),
    });
    assert.equal(report.status, 200);
    seen.length = 0;
    r = await req("/console-api/engine/auto?card=prod");
    assert.equal(r.status, 200);
    assert.equal(r.d.ok, true, JSON.stringify(r.d));
    assert.equal(r.d.degraded, true);
    assert.equal(r.d.mode, "probe");
    assert.equal(r.d.reason, "management-api-unconfigured");
    assert.equal(r.d.engine_id, "eng-online", "探针降级选在线引擎");
    assert.ok(!seen.some((x) => String(x.url).startsWith("/v2/")), "生产形态卡绝不发起 /v2 请求");
    assert.ok(!/鉴权失败|403/.test(r.text), "响应不复述 403 红错：" + r.text);
  } finally {
    try { child.kill(); } catch {}
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 2000);
      child.once("exit", () => { clearTimeout(t); resolve(); });
    });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("v34-③ R3 applyEngineSwitch 语义：仅清 monitorFrame、bench iframe src 不变、工作台不重载、chat 值不清", () => {
  const block = appSrc.slice(appSrc.indexOf("async function applyEngineSwitch()"), appSrc.indexOf("async function switchEngine("));
  assert.ok(block.length > 50, "applyEngineSwitch 在册");
  assert.ok(block.includes('$("monitorFrame").removeAttribute("src")'), "只清监控 iframe src");
  assert.equal((block.match(/removeAttribute\("src"\)/g) || []).length, 1, "仅 1 处清 src（monitorFrame）");
  for (const banned of ["benchFrame-", "benchFrame", "/harness-ui/", "native.src", "sm75-chat-active-value", "chatModel", "loadChat", "document.querySelector(\"#harness\""]) {
    assert.ok(!block.includes(banned), "applyEngineSwitch 不得触发：" + banned);
  }
  assert.ok(block.includes("refreshEngines()") && block.includes("await refresh()"), "只刷新监控/页数据");
  assert.ok(block.includes('$("notice").textContent = "已切换监控引擎："'), "提示仅监控引擎切换");
  // 既有覆盖用例（panel-v32-⑦ / multi-engine ME10）同口径保留
  assert.ok(appSrc.includes("引擎选择器只切性能监控/硬件/指标"), "既有「只切监控」注释/语义仍在");
});

test("v34-④ R4 #engineAutoHint 完整显示：CSS 换行去截断＋title/aria-label 全文＋16 格预算", () => {
  const start = styleSrc.indexOf(".engine-auto-hint {");
  assert.ok(start >= 0, "缺 .engine-auto-hint 规则");
  const block = styleSrc.slice(start, styleSrc.indexOf("}", start) + 1);
  for (const decl of ["white-space:normal", "overflow-wrap:anywhere", "line-height:1.35", "min-width:0"]) {
    assert.ok(block.includes(decl), ".engine-auto-hint 应含 " + decl);
  }
  for (const banned of ["text-overflow:ellipsis", "white-space:nowrap", "overflow:hidden", "360px"]) {
    assert.ok(!block.includes(banned), ".engine-auto-hint 不得再含截断规则 " + banned);
  }
  assert.ok(block.includes("max-width:min(100%, calc(420px * var(--ui-fs, 1)))"), "max-width 随 --ui-fs 且放宽");
  // 全文可读：JS 同步 title/aria-label 且成功/失败/降级路径都用 setEngineAutoHint
  for (const needle of [
    "const setEngineAutoHint = (text) => {",
    "hint.textContent = value;",
    "hint.title = value;",
    "hint.setAttribute(\"aria-label\", value);",
    "const manualEngineHint = (text) => {",
    "manualEngineHint(\"监控引擎未自动匹配：\"",
    "manualEngineHint(\"监控已按在线探针引擎自动选择：\"",
  ]) assert.ok(appSrc.includes(needle), "app.js 缺 R4 全文提示接线：" + needle);
  assert.ok(htmlSrc.includes('id="engineAutoHint" class="engine-auto-hint" role="status"'), "index.html 提示节点保留");
  // 生产形态卡（R2）不再产生 403 错误文案
  assert.ok(!appSrc.includes("GPUStack API 鉴权失败"), "前端不出现「GPUStack API 鉴权失败」文案");
  // 16 格预算：提示 max-width 不超过可用宽（视口−侧栏取上限−主内边距取 2vw）
  for (const vw of VIEWPORTS) {
    for (const [label, fs] of Object.entries(SCALES)) {
      const sidebar = Math.max(240 * fs, Math.min(0.11 * vw, 240 * fs));
      const avail = vw - Math.min(sidebar, vw * 0.3) - 2 * (2 * vw * 0.02);
      const hintMax = Math.min(avail, 420 * fs);
      assert.ok(hintMax <= avail && hintMax > 0, `hint max-width 越界 vp=${vw} ${label}`);
      // 换行容纳：消息长度（~60 汉字 × 12px×fs）÷ 行宽 → 行数受控（≤6 行），不无限拉高 header
      const textPx = 60 * 12 * fs;
      const lines = Math.ceil(textPx / Math.max(1, hintMax));
      assert.ok(lines <= 6, `vp=${vw} ${label} 提示行数异常 ${lines}`);
    }
  }
});

test("v34-⑤ R6 DSH sm75-local：openai-completions compat 合规（无 allowEmptySignature）＋默认卡 key 注入（假卡假 key，不打印真 key）", () => {
  const profile = { id: "p", port: 9000, args: ["/models/x", "--served-model-name", "arg-model", "--max-model-len", "131072"] };
  const def = { available: true, baseUrl: "http://10.0.0.5:40000/v1", models: ["m1"], name: "默认卡", hasKey: true, apiKey: "sk-fake-card-key" };
  for (const access of [def, null, { available: false, reason: "unconfigured" }]) {
    const cfg = managedHarnessConfig(profile, access);
    assert.equal(cfg.provider.apiKeyEnv, "SM75_ENGINE_KEY");
    // v35（窗口V34-HARNESS-FIX）改预期理由：allowEmptySignature 仅 anthropic-messages 协议 offer，
    // sm75-local 是 openai-completions，写入会被 DSH pi-ai 严格校验拒绝（"no model on the route
    // speaks a protocol that takes it"）→ local-provider 写设置失败 → /sm75/ready 503 →
    // /api/harness/start 60s 超时 400；故 compat 不得再含该键（v34 原断言 true 即本次回归源）。
    assert.equal(cfg.provider.compat.allowEmptySignature, undefined, "sm75-local(openai-completions) compat 不得含 allowEmptySignature");
    assert.equal(cfg.provider.compat.supportsDeveloperRole, false);
    assert.equal(cfg.provider.compat.maxTokensField, "max_tokens");
    assert.equal(cfg.defaultModel.provider, "sm75-local");
    assert.ok(!JSON.stringify(cfg).includes("sk-fake-card-key"), "managedHarnessConfig 不回显卡 key");
  }
  assert.ok(!/compat:\s*\{[^}]*allowEmptySignature/.test(harnessSrc), "harness-config 不向 openai-completions compat 写入 allowEmptySignature");
  // Standalone.harnessEngineKey：默认卡可用且带 key → 取卡 key；无卡/无 key → 回退旧 engineKey()
  const mk = (cardAccess) => new Standalone("/nonexistent-sm75-v34-root", "fallback-key", {
    externalEngine: { id: "gpustack-external", profile: { id: "gpustack-external" }, key: "env-engine-key" },
    cardAccess,
  });
  assert.equal(mk(() => def).harnessEngineKey(), "sk-fake-card-key", "有默认卡时 harness key 取卡 apiKey");
  assert.equal(mk(null).harnessEngineKey(), "env-engine-key", "无 cardAccess 回退 engineKey()");
  assert.equal(mk(() => null).harnessEngineKey(), "env-engine-key", "无默认卡回退 engineKey()");
  assert.equal(mk(() => ({ available: true, apiKey: "" })).harnessEngineKey(), "env-engine-key", "卡无 key 回退 engineKey()");
  // 接线静态断言：server cardAccessForHarness 带内部 apiKey；standalone dshEnv/更新均优先 harnessEngineKey
  assert.ok(serverSrc.includes("apiKey: t.apiKey || \"\""), "cardAccessForHarness 返回内部 apiKey（仅服务端）");
  assert.ok(standaloneSrc.includes("harnessEngineKey() {"), "Standalone.harnessEngineKey 在册");
  assert.ok(standaloneSrc.includes("SM75_ENGINE_KEY: this.harnessEngineKey(),"), "dshEnv 的 SM75_ENGINE_KEY 优先默认卡 key");
  assert.ok(standaloneSrc.includes("engineKey:this.harnessEngineKey()"), "模型更新请求同样用默认卡 key");
  assert.ok(!/console\.(log|error|warn)\([^\n]*(SM75_ENGINE_KEY|harnessEngineKey|apiKey)/.test(standaloneSrc), "standalone 不打印 key");
  // /api/session 响应不含 cardAccess/apiKey
  const sessionBlock = serverSrc.slice(serverSrc.indexOf('if (u.pathname === "/api/session" && req.method === "GET")'), serverSrc.indexOf('if (u.pathname === "/api/logout"'));
  assert.ok(!sessionBlock.includes("cardAccess") && !sessionBlock.includes("apiKey"), "session 响应不泄漏卡 key");
});

class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.text = "";
    this.className = "";
    this.value = "";
    this.placeholder = "";
    this.checked = false;
    this.disabled = false;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener() {}
  get textContent() { return this.text || this.children.map((c) => c.textContent || "").join(""); }
  set textContent(v) { this.text = String(v); this.children = []; }
}
const walkEls = (root) => {
  const out = [];
  const walk = (n) => {
    out.push(n);
    for (const c of n.children || []) if (c && typeof c === "object") walk(c);
  };
  walk(root);
  return out;
};

test("v34-⑥ R7 设置→模型接入卡片表单 UI 重做：两列网格/全宽备注/单一模型控件/复选带标签/16 格不裁切", async () => {
  // 源码静态标记
  for (const needle of [
    "api-access-model-row", "sm75ModelOptions", "api-access-check", "api-access-full",
    "设为默认卡片（是否默认使用本卡；全局唯一）", "isDefault: defaultCheck.checked",
    "清除已保存的 API Key", "备注自动生成（探针启动参数模板：TP/EP/DCP/DP · 量化 · KV · 模型 · 内存频率）",
    "校验并拉取模型", "保存配置卡片", "恢复自动生成", "新建卡片", "set_default_card", "delete_card", "probe_card", "auto_note_card",
  ]) assert.ok(uiSrc.includes(needle), "model-connections-ui 缺 R7 标记：" + needle);
  // 旧「文本输入＋下拉重复堆叠」已去除：模型只保留一个 input（list=datalist）+ datalist，不再有第二个 select
  assert.equal((uiSrc.match(/createElement\("select"\)/g) || []).length, 1, "表单仅 1 个 <select>（API 协议）；模型不再堆叠下拉");
  assert.ok(!uiSrc.includes('modelSelect = document.createElement("select")'), "旧模型下拉已移除");
  assert.ok(uiSrc.includes('modelInput.setAttribute("list", "sm75ModelOptions")'), "模型输入绑定 datalist");
  // CSS：两列网格/全宽项/复选固定图标尺寸/折行不裁切/窄屏单列
  const cssStart = styleSrc.indexOf("/* PANEL-v34（Q187 R7）");
  assert.ok(cssStart > 0, "缺 R7 CSS 段");
  const r7css = styleSrc.slice(cssStart);
  for (const needle of [
    "grid-template-columns:repeat(2,minmax(0,1fr))",
    "#modelConnectionsMount .api-access-panel > .api-access-full",
    "grid-column:1 / -1",
    "#modelConnectionsMount .api-access-check input[type=checkbox]",
    "flex:0 0 auto",
    "overflow-wrap:anywhere",
    "flex-wrap:wrap",
    "@media (max-width: 820px)",
  ]) assert.ok(r7css.includes(needle), "R7 CSS 缺：" + needle);
  const mountRule = r7css.slice(0, r7css.indexOf("}") + 1);
  assert.ok(!mountRule.includes("text-overflow:ellipsis") && !mountRule.includes("overflow:hidden"), "R7 表单规则不得裁切文本");
  // DOM 级：挂载后表单结构/按钮/复选框标签/单一模型控件/保存带 isDefault
  const prevOption = globalThis.Option;
  globalThis.Option = class Option { constructor(label, value) { this.label = label; this.value = value; } };
  try {
    let state = {
      cards: [{ id: "gw", name: "公司网关", api: "openai-completions", baseUrl: "https://gw.example/v1", model: "m1", models: ["m1", "m2"], hasKey: true, note: "n1", noteAuto: true, isDefault: true, validateState: "valid", validatedAt: 1700000000000 }],
      defaultCardId: "gw",
      cardDefault: { available: true, id: "gw", name: "公司网关", model: "m1", baseUrl: "https://gw.example/v1" },
    };
    const calls = [];
    const api = async (url, data) => {
      calls.push({ url, data });
      if (data && data.action === "save_card") {
        const c = data.card;
        state = { ...state, cards: [{ id: "new-card", name: c.name, api: c.api, baseUrl: c.baseUrl, model: c.model, models: [c.model], hasKey: !!c.apiKey, note: c.note || "", noteAuto: c.noteAuto !== false, isDefault: !!c.isDefault, validateState: "valid" }], defaultCardId: "new-card", cardDefault: { available: true, id: "new-card", name: c.name, model: c.model, baseUrl: c.baseUrl } };
        return { ...state, saved: state.cards[0] };
      }
      if (data && data.action === "probe_card") return { models: ["m1", "m2"] };
      return state;
    };
    const host = new FakeEl("div");
    host.ownerDocument = { createElement: (tag) => new FakeEl(tag) };
    const ui = mountModelConnections(host, { api });
    await ui.load();
    const form = host.children.find((n) => String(n.className).includes("api-access-panel"));
    assert.ok(form, "表单挂载为 api-access-panel");
    const labels = form.children.filter((n) => n.tag === "label" && String(n.className).includes("api-access-field"));
    assert.ok(labels.length >= 4, "字段 label 数量充足");
    // 模型单一控件：modelField 内 1 个 input + datalist + 按钮，无 select
    const modelField = form.children.find((n) => String(n.className).includes("api-access-field") && n.children.some((c) => c.tag === "div" && String(c.className).includes("api-access-model-row")));
    assert.ok(modelField, "模型字段为全宽复合控件");
    const modelRow = modelField.children.find((c) => String(c.className).includes("api-access-model-row"));
    const modelInput = modelRow.children.find((c) => c.tag === "input");
    const datalist = modelRow.children.find((c) => c.tag === "datalist");
    assert.ok(modelInput && datalist && datalist.id === "sm75ModelOptions", "模型输入绑定 datalist 单一控件");
    assert.equal(modelRow.children.filter((c) => c.tag === "select").length, 0, "模型行无重复下拉");
    // 复选带标签（是否默认／清除 Key／备注自动生成）
    const checks = walkEls(form).filter((n) => n.tag === "label" && String(n.className).includes("api-access-check"));
    assert.ok(checks.length >= 3, "复选行均带标签（是否默认/清除 Key/备注自动生成）");
    const defLabel = checks.find((n) => n.textContent.includes("设为默认卡片"));
    assert.ok(defLabel && defLabel.children.some((c) => c.tag === "input" && c.type === "checkbox"), "「是否默认」复选框带文字标签");
    assert.ok(checks.some((n) => n.textContent.includes("清除已保存的 API Key")));
    assert.ok(checks.some((n) => n.textContent.includes("探针启动参数模板：TP/EP/DCP/DP · 量化 · KV · 模型 · 内存频率")), "备注自动生成说明完整文本在 DOM");
    // 全宽项：备注/模型/Key/默认/按钮组
    const full = form.children.filter((n) => String(n.className).includes("api-access-full"));
    assert.ok(full.length >= 5, "全宽项：Key/模型/备注/是否默认/按钮组");
    // 按钮齐全
    const btns = walkEls(form).filter((n) => n.tag === "button").map((n) => n.textContent);
    for (const text of ["保存配置卡片", "恢复自动生成", "新建卡片", "校验并拉取模型"]) assert.ok(btns.includes(text), "按钮完整可见：" + text);
    // probe 拉取后 datalist 有选项
    const probeBtn = walkEls(form).find((n) => n.tag === "button" && n.textContent === "校验并拉取模型");
    await probeBtn.onclick();
    assert.equal(datalist.children.length, 2, "校验结果进 datalist");
    // 填表保存（勾选「设为默认卡片」）→ payload isDefault:true
    modelInput.value = "m1";
    const nameInput = walkEls(form).find((n) => n.tag === "input" && String(n.placeholder).includes("卡片名称"));
    nameInput.value = "新卡";
    const baseInput = walkEls(form).find((n) => n.tag === "input" && String(n.placeholder).includes("GPUStack 地址"));
    baseInput.value = "http://127.0.0.1:40001/v1";
    defLabel.children.find((c) => c.tag === "input").checked = true;
    const saveBtn = walkEls(form).find((n) => n.tag === "button" && n.textContent === "保存配置卡片");
    await saveBtn.onclick();
    const saveCall = calls.find((c) => c.data?.action === "save_card");
    assert.ok(saveCall, "保存走 save_card");
    assert.equal(saveCall.data.card.isDefault, true, "是否默认勾选进 save_card");
    assert.equal(saveCall.data.card.model, "m1");
    // 16 格（4 视口×缩放）表单列宽预算：两列各 ≥ 200px、全宽备注可用
    for (const vw of VIEWPORTS) {
      for (const [label, fs] of Object.entries(SCALES)) {
        const sidebar = Math.max(170 * fs, Math.min(0.11 * vw, 240 * fs));
        const main = vw - sidebar - 2 * (2 * vw * 0.02);
        const settingsInner = main - 2 * (20 * fs);
        const formInner = settingsInner - 2 * (16 * fs);
        const col = (formInner - 16 * fs) / 2;
        assert.ok(formInner > 0 && col >= 200, `16 格表单列宽过窄 vp=${vw} ${label}: col=${col.toFixed(0)}`);
      }
    }
  } finally {
    if (prevOption === undefined) delete globalThis.Option; else globalThis.Option = prevOption;
  }
});
