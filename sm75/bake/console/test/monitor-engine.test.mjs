// A21 PANEL-MONFIX 单测：监控 metrics/spec/history 按选中引擎解析指标源（不混引擎数据）。
// 真实 HTTP 子进程（临时 SM75_CONSOLE_ROOT）＋本机 mock 引擎上游；零卡，不触真机/镜像/GPUStack。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const serverSrc = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");

const PROBE_TOKEN = "monfix-probe-token";
const ENGINE_KEY = "engine-key-test";
const NOW_SEC = Math.floor(Date.now() / 1000);
const TS = NOW_SEC - 1;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

const close = (server) => new Promise((resolve) => server.close(() => resolve()));

// mock 引擎上游：/metrics（Prometheus 文本）、/monitor/spec_decode（GET/POST JSON）；其余 404（/health 404 → collectTimer 跳过）
async function mockEngine(label) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let parsed = null;
    try { parsed = rawBody ? JSON.parse(rawBody) : null; } catch {}
    seen.push({ method: req.method, url: req.url, headers: req.headers, body: rawBody, parsed });
    if (req.url === "/metrics") {
      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
      return res.end(`# HELP ${label}_marker\n${label}_METRICS_MARKER 7\n`);
    }
    if (req.url === "/monitor/spec_decode" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({
        spec_configured: true, mode: "mtp", num_speculative_tokens: 3,
        enabled: false, pending: false, marker: label,
      }));
    }
    if (req.url === "/monitor/spec_decode" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({
        desired_enabled: parsed && typeof parsed.enabled === "boolean" ? parsed.enabled : true,
        pending: true, marker: label,
      }));
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });
  const port = await listen(server);
  return { server, port, seen };
}

async function mock404() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("no route");
  });
  const port = await listen(server);
  return { server, port, seen };
}

function frame(engineId, { baseUrl, hasKey = false, modelAccessNull = false, over = {} } = {}) {
  return {
    schema: "sm75.probe.v1",
    engine_id: engineId,
    runtime: "sm75",
    ts: TS,
    seq: 1,
    probe: { version: "1.0.0", interval_s: 10 },
    gpus: [{ index: 0, uuid: `GPU-${engineId}`, name: "Tesla T10", util: 10, mem_used_mib: 1024, mem_total_mib: 16384, temp: 40, power_w: 30, pstate: "P0" }],
    engine: { up: true, model: `model-${engineId}` },
    model_access: modelAccessNull ? null : {
      provider: "gpustack-engine",
      name: "GPUStack 引擎",
      api: "openai-completions",
      baseUrl,
      models: [`model-${engineId}`],
      hasKey,
      source: "probe",
      updatedAt: TS,
    },
    ...over,
  };
}

async function startPanel(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-monfix-"));
  const port = await freePort();
  const childEnv = { ...process.env };
  for (const k of [
    "SM75_ENGINE_ID", "SM75_PROBE_ENGINE_ID", "SM75_ENGINE_URL", "SM75_SINGLE_CONTAINER",
    "SM75_EXTENSIONS", "SM75_EXTENSIONS_FORCE", "SM75_LAUNCH_PROFILE", "SM75_ENGINE_MODEL",
    "SM75_ENGINE_KEY", "SM75_ENGINE_ARGS", "SM75_ENGINE_MODEL_PATH", "SM75_ENGINE_IMAGE",
  ]) delete childEnv[k];
  Object.assign(childEnv, {
    SM75_CONSOLE_ROOT: dir,
    SM75_CONSOLE_PORT: String(port),
    SM75_CONSOLE_HOST: "127.0.0.1",
    SM75_PROBE_TOKEN: PROBE_TOKEN,
    // v47：旧 MONFIX 精确命中计数测试关闭后台历史采样器（新 v47 测试单独开启采样验证持久化）。
    SM75_HISTORY_SAMPLE_MS: "0",
    ...env,
  });
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: consoleDir,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (c) => { output += c; });
  child.stderr.on("data", (c) => { output += c; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  let up = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw Error("panel exited early: " + output);
    try {
      const r = await fetch(base + "/console-api/session");
      if (r.ok) { up = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  if (!up) {
    child.kill();
    throw Error("panel failed to start: " + output);
  }
  const key = fs.readFileSync(path.join(dir, "key"), "utf8").trim();
  const authHeaders = { Authorization: "Bearer " + key };
  const request = async (p, { method = "GET", body, engine, headers = {} } = {}) => {
    const h = { ...headers };
    if (engine) h["x-sm75-engine"] = engine;
    if (body !== undefined) h["Content-Type"] = "application/json";
    const r = await fetch(base + p, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let d = null;
    try { d = JSON.parse(text); } catch {}
    return { status: r.status, d, text, contentType: r.headers.get("content-type") || "" };
  };
  const get = (p, engine) => request(p, { headers: { ...authHeaders }, engine });
  const post = (p, body, engine) => request(p, { method: "POST", body, engine, headers: { ...authHeaders } });
  const report = (f) => request("/api/engine/v1/report", {
    method: "POST", body: f, headers: { Authorization: "Bearer " + PROBE_TOKEN },
  });
  const stop = async () => {
    try { child.kill(); } catch {}
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 2000);
      child.once("exit", () => { clearTimeout(t); resolve(); });
    });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  return { base, get, post, report, stop, output: () => output };
}

const PROFILE = "/console-api/profiles/gpustack-external";
const authMetricsHits = (up) => up.seen.filter((r) => r.url === "/metrics" && r.headers.authorization).length;
const metricsHits = (up) => up.seen.filter((r) => r.url === "/metrics").length;
const specHits = (up, method) => up.seen.filter((r) => r.url === "/monitor/spec_decode" && r.method === method).length;
const sha256hex = (s) => crypto.createHash("sha256").update(s).digest("hex");

test("MONFIX0 静态：指标源按引擎解析 helper 在册，metrics/monitor/spec/history 路由均接入", () => {
  assert.ok(serverSrc.includes("function metricsSourceFor(req, p, payload)"), "metricsSourceFor helper 在册");
  assert.ok(serverSrc.includes('action === "metrics"') && serverSrc.includes("metricsSourceFor(req, p)"), "metrics 路由解析选中引擎");
  assert.ok(serverSrc.includes("const engineQuery = eng.requested"), "monitor HTML 带 engine query");
  assert.ok(serverSrc.includes('metricsSourceFor(req, p, req.method === "POST" ? b : undefined)'), "spec GET/POST 按选中引擎");
  // v47：history 改为按选中引擎键读取持久化时序（非主引擎不再固定空点集；不可用源才空并带 source/message）。
  assert.ok(serverSrc.includes("function metricsSourceForEngine(eng, p)") && serverSrc.includes("function metricsSourceFor(req, p, payload)"), "指标源解析 engine 参数化（后台采样复用）");
  assert.ok(serverSrc.includes("function telemetryKeyFor(src, p)") && serverSrc.includes("telemetry.flushIfDirty(key)"), "history 按引擎键读取并落盘");
  assert.ok(serverSrc.includes("retention_h: HISTORY_RETENTION_H") && serverSrc.includes('SM75_HISTORY_RETENTION_H') && serverSrc.includes('SM75_HISTORY_SAMPLE_MS'), "v47：保留 24h/采样间隔可配");
  assert.ok(serverSrc.includes("async function collectHistoryOnce()") && serverSrc.includes("metricsSourceForEngine(eng, p)"), "后台按探针 engine_id 采样沉淀");
  assert.ok(!serverSrc.includes('fetch(endpoint(p) + "/monitor/spec_decode"'), "spec 不得固定打 endpoint(p)");
  assert.ok(!serverSrc.includes("src.keyed || src.hasKey"), "B1FIX(S1)：跨 origin hasKey 不得发主引擎 Key");
  assert.ok(serverSrc.includes("if (src.keyed) headers.Authorization = `Bearer ${engineKey()}`;"), "仅同源主源（src.keyed）带 Authorization");
});

test("MONFIX1 /metrics 按选中引擎定向：B 只去 B 源，A/无参数走主引擎，未知 engine 404", { timeout: 40000 }, async () => {
  const upA = await mockEngine("A");
  const upB = await mockEngine("B");
  const panel = await startPanel({
    SM75_ENGINE_URL: `http://127.0.0.1:${upA.port}`,
    SM75_ENGINE_KEY: ENGINE_KEY,
  });
  try {
    assert.equal((await panel.report(frame("eng-a", { baseUrl: `http://127.0.0.1:${upA.port}/v1` }))).status, 200);
    assert.equal((await panel.report(frame("eng-b", { baseUrl: `http://127.0.0.1:${upB.port}/v1` }))).status, 200);

    // B：只打到 B 源，带 B 数据，不打 A；hasKey=false 不发主引擎 Key
    let r = await panel.get(`${PROFILE}/metrics?engine=eng-b`);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes("B_METRICS_MARKER"), "B metrics 返回 B 数据");
    assert.ok(!r.text.includes("A_METRICS_MARKER"), "B metrics 不混 A 数据");
    assert.equal(metricsHits(upB), 1, "B 源被调用 1 次");
    assert.equal(upB.seen.at(-1).headers.authorization, undefined, "hasKey=false 不携带 Authorization");
    assert.equal(authMetricsHits(upA), 0, "B 请求不触达 A 源");

    // /console-api/ 前缀同样按引擎定向
    r = await panel.get(`/console-api/profiles/gpustack-external/metrics?engine=eng-b`);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes("B_METRICS_MARKER"));
    assert.equal(metricsHits(upB), 2);

    // A（显式）：主引擎 origin 命中 endpoint(p)＋engineKey()
    r = await panel.get(`${PROFILE}/metrics?engine=eng-a`);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes("A_METRICS_MARKER"));
    assert.ok(!r.text.includes("B_METRICS_MARKER"));
    assert.equal(authMetricsHits(upA), 1, "A metrics 走主引擎路径（带 Authorization）");
    const aCall = upA.seen.filter((x) => x.url === "/metrics" && x.headers.authorization).at(-1);
    assert.equal(aCall.headers.authorization, `Bearer ${ENGINE_KEY}`, "主引擎沿用 engineKey()");
    assert.equal(metricsHits(upB), 2, "A 请求不触达 B 源");

    // 无 engine 参数：默认第一引擎 eng-a（主引擎 origin）→ 旧行为
    r = await panel.get(`${PROFILE}/metrics`);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes("A_METRICS_MARKER"));
    assert.equal(authMetricsHits(upA), 2);
    assert.equal(metricsHits(upB), 2);

    // header x-sm75-engine 备选方式
    r = await panel.get(`${PROFILE}/metrics`, "eng-b");
    assert.equal(r.status, 200);
    assert.ok(r.text.includes("B_METRICS_MARKER"));
    assert.equal(metricsHits(upB), 3);

    // 未知 engine：404，不触达任何源
    r = await panel.get(`${PROFILE}/metrics?engine=ghost`);
    assert.equal(r.status, 404);
    assert.equal(r.d.error, "engine_not_found");
    assert.equal(authMetricsHits(upA), 2, "未知 engine 不回退 A");
    assert.equal(metricsHits(upB), 3, "未知 engine 不回退 B");
  } finally {
    await panel.stop();
    await close(upA.server);
    await close(upB.server);
  }
});

test("MONFIX2 B 不可达/无来源/上游错误 → 可读 502/503 且绝不回退 A；跨 origin 不发主引擎 Key（S1）", { timeout: 40000 }, async () => {
  const upA = await mockEngine("A");
  const upB = await mockEngine("B");
  const upBk = await mockEngine("BK");
  const up404 = await mock404();
  const deadPort = await freePort();
  const panel = await startPanel({
    SM75_ENGINE_URL: `http://127.0.0.1:${upA.port}`,
    SM75_ENGINE_KEY: ENGINE_KEY,
  });
  try {
    await panel.report(frame("eng-a", { baseUrl: `http://127.0.0.1:${upA.port}/v1` }));
    await panel.report(frame("eng-b", { baseUrl: `http://127.0.0.1:${upB.port}/v1`, hasKey: false }));
    await panel.report(frame("eng-bk", { baseUrl: `http://127.0.0.1:${upBk.port}/v1`, hasKey: true }));
    await panel.report(frame("eng-dead", { baseUrl: `http://127.0.0.1:${deadPort}/v1` }));
    await panel.report(frame("eng-noma", { modelAccessNull: true }));
    await panel.report(frame("eng-bad", { baseUrl: `http://127.0.0.1:${up404.port}/v1` }));

    // B 不可达（dead port）：metrics/spec GET/POST 均 502 可读错误，绝不调用 A
    let r = await panel.get(`${PROFILE}/metrics?engine=eng-dead`);
    assert.equal(r.status, 502);
    assert.equal(r.d.error, "metrics_source_unreachable");
    assert.equal(r.d.engine_id, "eng-dead");
    assert.equal(r.d.source, `http://127.0.0.1:${deadPort}`);
    assert.ok(r.d.message.includes("不回退主引擎数据"), "错误信息可读");
    assert.ok(!r.text.includes("A_METRICS_MARKER"), "错误响应不含 A 数据");
    assert.equal(authMetricsHits(upA), 0, "B 不可达不触达 A");

    r = await panel.get(`${PROFILE}/spec?engine=eng-dead`);
    assert.equal(r.status, 502);
    assert.equal(r.d.error, "spec_source_unreachable");
    assert.equal(r.d.engine_id, "eng-dead");
    assert.equal(specHits(upA, "GET"), 0, "spec GET(B 不可达) 不触达 A");

    r = await panel.post(`${PROFILE}/spec?engine=eng-dead`, { enabled: true });
    assert.equal(r.status, 502);
    assert.equal(r.d.error, "spec_source_unreachable");
    assert.equal(specHits(upA, "POST"), 0, "spec POST(B 不可达) 不触达 A");

    // 多引擎下选中引擎无 model_access.baseUrl：503 无来源，不混 A
    r = await panel.get(`${PROFILE}/metrics?engine=eng-noma`);
    assert.equal(r.status, 503);
    assert.equal(r.d.error, "metrics_source_unavailable");
    assert.equal(r.d.engine_id, "eng-noma");
    assert.equal(authMetricsHits(upA), 0, "无来源不回退 A");
    r = await panel.get(`${PROFILE}/spec?engine=eng-noma`);
    assert.equal(r.status, 503);
    assert.equal(r.d.error, "spec_source_unavailable");
    r = await panel.post(`${PROFILE}/spec?engine=eng-noma`, { enabled: true });
    assert.equal(r.status, 503);
    assert.equal(r.d.error, "spec_source_unavailable");
    assert.equal(specHits(upA, "GET"), 0);
    assert.equal(specHits(upA, "POST"), 0);

    // B 可达但端点 404：502 可读错误（含 upstream_status），不回退 A
    r = await panel.get(`${PROFILE}/metrics?engine=eng-bad`);
    assert.equal(r.status, 502);
    assert.equal(r.d.error, "metrics_source_error");
    assert.equal(r.d.upstream_status, 404);
    assert.ok(r.d.message.includes("HTTP 404"));
    assert.equal(authMetricsHits(upA), 0);
    r = await panel.get(`${PROFILE}/spec?engine=eng-bad`);
    assert.equal(r.status, 502);
    assert.equal(r.d.error, "spec_source_error");
    assert.equal(r.d.upstream_status, 404);
    r = await panel.post(`${PROFILE}/spec?engine=eng-bad`, { enabled: true });
    assert.equal(r.status, 502);
    assert.equal(r.d.error, "spec_source_error");
    assert.equal(specHits(upA, "GET"), 0);
    assert.equal(specHits(upA, "POST"), 0);

    // hasKey=true：不同 origin 仍不发 Authorization（B1FIX S1：面板无该引擎 Key，不把主引擎 Key 外发）；spec POST 仅带 x-api-key-hash（哈希≠Key，既有契约）
    r = await panel.get(`${PROFILE}/metrics?engine=eng-bk`);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes("BK_METRICS_MARKER"));
    assert.equal(metricsHits(upBk), 1);
    assert.equal(upBk.seen.filter((x) => x.url === "/metrics").at(-1).headers.authorization, undefined, "跨 origin hasKey=true 不发 Authorization");
    assert.equal(authMetricsHits(upA), 0);
    r = await panel.get(`${PROFILE}/spec?engine=eng-bk`);
    assert.equal(r.status, 200);
    assert.equal(r.d.marker, "BK");
    assert.equal(upBk.seen.filter((x) => x.url === "/monitor/spec_decode" && x.method === "GET").at(-1).headers.authorization, undefined, "跨 origin hasKey=true spec GET 不发 Authorization（S1）");
    r = await panel.post(`${PROFILE}/spec?engine=eng-bk`, { enabled: false });
    assert.equal(r.status, 200);
    assert.equal(r.d.marker, "BK");
    assert.equal(r.d.desired_enabled, false);
    const bkPost = upBk.seen.filter((x) => x.url === "/monitor/spec_decode" && x.method === "POST").at(-1);
    assert.equal(bkPost.headers.authorization, undefined, "跨 origin hasKey=true 不发 Authorization（S1）");
    assert.equal(bkPost.headers["x-api-key-hash"], sha256hex(ENGINE_KEY), "hasKey=true 携带 x-api-key-hash（哈希非 Key）");
    assert.equal(specHits(upA, "POST"), 0);

    // hasKey=false：不同 origin 不带 Authorization / x-api-key-hash
    r = await panel.get(`${PROFILE}/metrics?engine=eng-b`);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes("B_METRICS_MARKER"));
    assert.equal(upB.seen.filter((x) => x.url === "/metrics").at(-1).headers.authorization, undefined);
    r = await panel.post(`${PROFILE}/spec?engine=eng-b`, { enabled: true });
    assert.equal(r.status, 200);
    assert.equal(r.d.marker, "B");
    assert.equal(r.d.desired_enabled, true);
    const bPost = upB.seen.filter((x) => x.url === "/monitor/spec_decode" && x.method === "POST").at(-1);
    assert.equal(bPost.headers.authorization, undefined, "hasKey=false 不发 Authorization");
    assert.equal(bPost.headers["x-api-key-hash"], undefined, "hasKey=false 不发 x-api-key-hash");
    assert.equal(authMetricsHits(upA), 0);
    assert.equal(specHits(upA, "POST"), 0);
  } finally {
    await panel.stop();
    await close(upA.server);
    await close(upB.server);
    await close(upBk.server);
    await close(up404.server);
  }
});

test("MONFIX3 monitor HTML 带 engine 参数；无 engine 向后兼容；HTML 内 URL 端到端打到选中引擎", { timeout: 40000 }, async () => {
  const upA = await mockEngine("A");
  const upB = await mockEngine("B");
  const panel = await startPanel({
    SM75_ENGINE_URL: `http://127.0.0.1:${upA.port}`,
    SM75_ENGINE_KEY: ENGINE_KEY,
  });
  try {
    await panel.report(frame("eng-a", { baseUrl: `http://127.0.0.1:${upA.port}/v1` }));
    await panel.report(frame("eng-b", { baseUrl: `http://127.0.0.1:${upB.port}/v1` }));

    // 带 ?engine=eng-b：metrics/spec/history URL 均带 engine 参数
    let r = await panel.get(`${PROFILE}/monitor?engine=eng-b`);
    assert.equal(r.status, 200);
    assert.ok(r.contentType.includes("text/html"), "返回监控页 HTML");
    assert.ok(r.text.includes("/console-api/profiles/gpustack-external/metrics?engine=eng-b"), "metrics URL 带 engine");
    assert.ok(r.text.includes("/console-api/profiles/gpustack-external/spec?engine=eng-b"), "spec URL 带 engine");
    assert.ok(r.text.includes("/console-api/profiles/gpustack-external/history?engine=eng-b"), "history URL 带 engine");
    assert.ok(!r.text.includes("/console-api/profiles/gpustack-external/metrics'"), "metrics URL 不再是无参旧 URL");
    assert.ok(!r.text.includes("/console-api/profiles/gpustack-external/spec'"), "spec URL 不再是无参旧 URL");

    // 从 B 页 HTML 里取 metrics/spec URL 端到端请求 → 只去 B 源
    const metricsUrl = r.text.match(/fetch\('([^']*\/metrics[^']*)'/)[1];
    const specUrl = r.text.match(/fetch\('([^']*\/spec[^']*)'/)[1];
    assert.ok(metricsUrl.startsWith("/console-api/profiles/gpustack-external/metrics?engine=eng-b"));
    assert.ok(specUrl.startsWith("/console-api/profiles/gpustack-external/spec?engine=eng-b"));
    let m = await panel.get(metricsUrl);
    assert.equal(m.status, 200);
    assert.ok(m.text.includes("B_METRICS_MARKER"), "B 页 metrics URL 返回 B 数据");
    assert.ok(!m.text.includes("A_METRICS_MARKER"));
    let s = await panel.get(specUrl);
    assert.equal(s.status, 200);
    assert.equal(s.d.marker, "B", "B 页 spec URL 返回 B 数据");
    assert.equal(authMetricsHits(upA), 0, "B 页端到端不触达 A metrics");
    assert.equal(specHits(upA, "GET"), 0, "B 页端到端不触达 A spec");

    // 无 engine 参数：旧 URL 不变（向后兼容）
    r = await panel.get(`${PROFILE}/monitor`);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes("/console-api/profiles/gpustack-external/metrics'"), "无 engine 保留旧 metrics URL");
    assert.ok(r.text.includes("/console-api/profiles/gpustack-external/spec'"), "无 engine 保留旧 spec URL");
    assert.ok(r.text.includes("SM75_HISTORY_URL='/console-api/profiles/gpustack-external/history'"), "无 engine 保留旧 history URL");
    assert.ok(!r.text.includes("?engine="), "无 engine 时不追加 engine 参数");

    // 未知 engine：404
    r = await panel.get(`${PROFILE}/monitor?engine=ghost`);
    assert.equal(r.status, 404);
    assert.equal(r.d.error, "engine_not_found");
  } finally {
    await panel.stop();
    await close(upA.server);
    await close(upB.server);
  }
});

test("MONFIX4 /spec GET/POST 按 engine 定向（含 body.engine_id 优先）；v47 history 按引擎分存不混 A 历史", { timeout: 40000 }, async () => {
  const upA = await mockEngine("A");
  const upB = await mockEngine("B");
  const panel = await startPanel({
    SM75_ENGINE_URL: `http://127.0.0.1:${upA.port}`,
    SM75_ENGINE_KEY: ENGINE_KEY,
  });
  try {
    await panel.report(frame("eng-a", { baseUrl: `http://127.0.0.1:${upA.port}/v1` }));
    await panel.report(frame("eng-b", { baseUrl: `http://127.0.0.1:${upB.port}/v1` }));

    // spec GET：B 只去 B；A 走主引擎；无参数默认第一引擎（A）
    let r = await panel.get(`${PROFILE}/spec?engine=eng-b`);
    assert.equal(r.status, 200);
    assert.equal(r.d.marker, "B");
    assert.equal(r.d.desired_enabled, false);
    assert.equal(r.d.auth_required, false);
    assert.equal(specHits(upB, "GET"), 1);
    assert.equal(specHits(upA, "GET"), 0, "spec GET(B) 不触达 A");

    r = await panel.get(`${PROFILE}/spec?engine=eng-a`);
    assert.equal(r.status, 200);
    assert.equal(r.d.marker, "A");
    assert.equal(specHits(upA, "GET"), 1);
    r = await panel.get(`${PROFILE}/spec`);
    assert.equal(r.status, 200);
    assert.equal(r.d.marker, "A", "无 engine 参数默认第一引擎（旧行为兼容）");
    assert.equal(specHits(upA, "GET"), 2);

    // spec POST：B 只去 B（body 无 engine_id，靠 ?engine=）
    r = await panel.post(`${PROFILE}/spec?engine=eng-b`, { enabled: true });
    assert.equal(r.status, 200);
    assert.equal(r.d.marker, "B");
    assert.equal(r.d.desired_enabled, true);
    assert.equal(r.d.pending, true);
    const bPost = upB.seen.filter((x) => x.url === "/monitor/spec_decode" && x.method === "POST");
    assert.equal(bPost.length, 1);
    assert.deepEqual(bPost[0].parsed, { enabled: true });
    assert.equal(specHits(upA, "POST"), 0, "spec POST(B) 不触达 A");

    // spec POST body.engine_id 优先（无 ?engine=）
    r = await panel.post(`${PROFILE}/spec`, { enabled: false, engine_id: "eng-b" });
    assert.equal(r.status, 200);
    assert.equal(r.d.marker, "B");
    assert.equal(upB.seen.filter((x) => x.url === "/monitor/spec_decode" && x.method === "POST").length, 2);
    assert.equal(specHits(upA, "POST"), 0);

    // spec POST 主引擎：旧行为不变（无 Authorization，但带 x-api-key-hash = sha256(engineKey())）
    r = await panel.post(`${PROFILE}/spec?engine=eng-a`, { enabled: false });
    assert.equal(r.status, 200);
    assert.equal(r.d.marker, "A");
    assert.equal(r.d.desired_enabled, false);
    const aPost = upA.seen.filter((x) => x.url === "/monitor/spec_decode" && x.method === "POST").at(-1);
    assert.deepEqual(aPost.parsed, { enabled: false });
    assert.equal(aPost.headers["x-api-key-hash"], sha256hex(ENGINE_KEY), "主引擎 POST 沿用 x-api-key-hash");
    assert.equal(specHits(upB, "POST"), 2);

    // v47：history 按引擎键持久化（经 /metrics 代理记录）——B 只含 B 数据、A 只含 A 数据、独立不混；未知 engine 404。
    let mb = await panel.get(`${PROFILE}/metrics?engine=eng-b`);
    assert.equal(mb.status, 200);
    assert.ok(mb.text.includes("B_METRICS_MARKER"));
    let ma = await panel.get(`${PROFILE}/metrics?engine=eng-a`);
    assert.equal(ma.status, 200);
    assert.ok(ma.text.includes("A_METRICS_MARKER"));
    r = await panel.get(`${PROFILE}/history?engine=eng-b`);
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.d.points) && r.d.points.length > 0, "B 引擎 history 返回 B 持久化点集（不再空）");
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.source, "origin");
    assert.ok(r.d.points.every((x) => typeof x.t === "number" && x.m && typeof x.m === "object"), "点形 {t,m,...}");
    assert.ok(r.d.points.some((x) => x.m.B_METRICS_MARKER), "B 历史含 B 指标");
    assert.ok(!r.d.points.some((x) => x.m.A_METRICS_MARKER), "B 历史不混 A 指标");
    r = await panel.get(`${PROFILE}/history?engine=eng-a`);
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.d.points) && r.d.points.length > 0, "主引擎 history 返回持久化点集");
    assert.equal(r.d.engine_id, "eng-a");
    assert.equal(r.d.source, undefined, "主引擎保持旧 shape（无 source 字段）");
    assert.ok(r.d.points.some((x) => x.m.A_METRICS_MARKER));
    assert.ok(!r.d.points.some((x) => x.m.B_METRICS_MARKER), "A 历史不混 B 指标");
    r = await panel.get(`${PROFILE}/history`);
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.d.points) && r.d.points.length > 0, "无 engine 默认第一引擎（A）历史");
    r = await panel.get(`${PROFILE}/history?engine=ghost`);
    assert.equal(r.status, 404);
    assert.equal(r.d.error, "engine_not_found");
  } finally {
    await panel.stop();
    await close(upA.server);
    await close(upB.server);
  }
});
