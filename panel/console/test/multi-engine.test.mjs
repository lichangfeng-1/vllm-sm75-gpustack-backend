// Q75 MULTI-ENGINE 单测：引擎注册/选择（probe-summary）＋按 engine 一一对应的 API（真实 HTTP 子进程）＋
// model-access 按 engine 分开（default/active）＋测试页代理按 engine 定向＋前端选择器静态断言。
// 零卡：全部 mock 探针帧；服务器以临时 SM75_CONSOLE_ROOT 启动，不触真机/镜像/GPUStack。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  listEngines,
  selectProbeFrame,
  resolveEngine,
  requestedEngineId,
  liveSummaryFromProbe,
  hardwareFromProbe,
} from "../probe-summary.mjs";
import {
  defaultAccessFromProbe,
  getActive,
  setActiveDefault,
  setActiveCustom,
  restoreActiveDefault,
  resolveActiveModelAccess,
  resolveActiveOpenAiTarget,
  reconcileActive,
  publicState,
  activeRecordId,
} from "../model-access.mjs";
import { saveConnection, deleteConnection, chatModelsResponse } from "../chat-models.mjs";
import { OriginalTests } from "../original-tests.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const serverSrc = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
const appSrc = fs.readFileSync(path.join(consoleDir, "public/app.js"), "utf8");
const htmlSrc = fs.readFileSync(path.join(consoleDir, "public/index.html"), "utf8");
const liveSrc = fs.readFileSync(path.join(consoleDir, "public/live-summary.js"), "utf8");
const originalSrc = fs.readFileSync(path.join(consoleDir, "original-tests.mjs"), "utf8");
const styleSrc = fs.readFileSync(path.join(consoleDir, "public/style.css"), "utf8");

const NOW_SEC = Math.floor(Date.now() / 1000);
const TS_A = NOW_SEC - 1;
const TS_B = NOW_SEC - 2;
const TS_OLD = NOW_SEC - 3600;

function ma(baseUrl, models, updatedAt) {
  return {
    provider: "gpustack-engine",
    name: "GPUStack 引擎",
    api: "openai-completions",
    baseUrl,
    models,
    hasKey: false,
    source: "probe",
    updatedAt,
  };
}

function frameA(over = {}) {
  return {
    schema: "sm75.probe.v1",
    engine_id: "eng-a",
    runtime: "sm75",
    ts: TS_A,
    seq: 1,
    probe: { version: "1.0.0", interval_s: 10 },
    gpus: [
      { index: 0, uuid: "GPU-A0", name: "Tesla T10", util: 11, mem_used_mib: 1111, mem_total_mib: 16384, temp: 41, power_w: 31.5, pstate: "P0" },
    ],
    engine: {
      up: true, model: "model-a", prefill_tps: 1111.5, decode_tps: 41.25,
      kv_cache_pct: 11.5, prefix_cache_hit_pct: 12.5, requests: { running: 1, waiting: 0 },
    },
    power: { mode: "pstate", state: "active", pstate_low: 8, pstate_high: 16, idle_timeout_s: 1800, idle_remaining_s: 1790 },
    p2p: [{ source: 0, target: 1, read: 0, write: 0 }],
    topology: { matrix: { command: "nvidia-smi topo -m", output: "A-topo", error: null, exitCode: 0 } },
    model_access: ma("http://10.0.0.11:40001/v1", ["model-a1", "model-a2"], TS_A),
    ...over,
  };
}

function frameB(over = {}) {
  return {
    schema: "sm75.probe.v1",
    engine_id: "eng-b",
    runtime: "rt",
    ts: TS_B,
    seq: 1,
    probe: { version: "1.0.0", interval_s: 10 },
    gpus: [
      { index: 0, uuid: "GPU-B0", name: "Tesla T10", util: 88, mem_used_mib: 12222, mem_total_mib: 16384, temp: 82, power_w: 77.5, pstate: "P0" },
    ],
    engine: {
      up: true, model: "model-b", prefill_tps: 2222.5, decode_tps: 96.5,
      kv_cache_pct: 66.5, prefix_cache_hit_pct: 67.5, requests: { running: 2, waiting: 0 },
    },
    power: { mode: "pstate", state: "idle", pstate_low: 8, pstate_high: 16, idle_timeout_s: 900, idle_remaining_s: 0 },
    p2p: [{ source: 0, target: 1, read: 3, write: 3 }],
    topology: { matrix: { command: "nvidia-smi topo -m", output: "B-topo", error: null, exitCode: 0 } },
    model_access: ma("http://10.0.0.22:40002/v1", ["model-b1"], TS_B),
    ...over,
  };
}

function frameStaleC(over = {}) {
  return {
    schema: "sm75.probe.v1",
    engine_id: "eng-c",
    runtime: "fl",
    ts: TS_OLD,
    seq: 1,
    probe: { version: "1.0.0", interval_s: 2 },
    gpus: [{ index: 0, uuid: "GPU-C0", name: "Tesla T10", util: 33, mem_used_mib: 3333, mem_total_mib: 16384, temp: 99, power_w: 55.5, pstate: "P8" }],
    engine: { up: false, model: "model-c", prefill_tps: 3333.5, decode_tps: 7.5, kv_cache_pct: 33.5, prefix_cache_hit_pct: 34.5 },
    power: { mode: "pstate", state: "idle", pstate_low: 8, pstate_high: 16, idle_timeout_s: 1800, idle_remaining_s: 0 },
    p2p: [],
    topology: {},
    model_access: ma("http://10.0.0.33:40003/v1", ["model-c1"], TS_OLD),
    ...over,
  };
}

function fakeStore() {
  const map = new Map();
  return {
    get(kind, id) { return map.get(kind + ":" + id) ?? null; },
    put(kind, id, value) { map.set(kind + ":" + id, structuredClone(value)); return value; },
    list(kind) {
      return [...map.entries()].filter(([k]) => k.startsWith(kind + ":")).map(([, v]) => structuredClone(v));
    },
    remove(kind, id) { map.delete(kind + ":" + id); },
  };
}

function stateMock() {
  return {
    engines: {
      "eng-a": { frame: frameA(), receivedAt: Date.now(), stale: false },
      "eng-b": { frame: frameB(), receivedAt: Date.now(), stale: false },
      "eng-c": { frame: frameStaleC(), receivedAt: Date.now() - 3_600_000, stale: true },
    },
  };
}

// ---------------- 1. 引擎注册与选择（纯函数） ----------------

test("ME1 listEngines：两引擎元数据（model/runtime/online/updatedAt/stale/hasModelAccess）按 engine_id 排序", () => {
  const rows = listEngines(stateMock());
  assert.deepEqual(rows.map((r) => r.engine_id), ["eng-a", "eng-b", "eng-c"]);
  assert.deepEqual(rows[0], {
    engine_id: "eng-a",
    model: "model-a",
    runtime: "sm75",
    online: true,
    updatedAt: TS_A,
    stale: false,
    hasModelAccess: true,
  });
  assert.equal(rows[1].model, "model-b");
  assert.equal(rows[1].runtime, "rt");
  assert.equal(rows[1].online, true);
  assert.equal(rows[1].updatedAt, TS_B);
  assert.equal(rows[2].stale, true);
  assert.equal(rows[2].online, false, "stale 引擎 online=false");
  // model 回退：无 engine.model 时取 model_access.models[0]；无 model_access 时 hasModelAccess=false
  const fallback = listEngines({
    engines: {
      x: { frame: { ts: 1, engine: {}, model_access: { models: ["only-ma"] } }, stale: false },
      y: { frame: { ts: 2, engine: {}, model_access: null }, stale: false },
      z: {}, // 无 frame
    },
  });
  assert.equal(fallback.find((r) => r.engine_id === "x").model, "only-ma");
  assert.equal(fallback.find((r) => r.engine_id === "y").hasModelAccess, false);
  assert.equal(fallback.find((r) => r.engine_id === "z").online, false);
  assert.deepEqual(listEngines(null), []);
});

test("ME2 selectProbeFrame 显式 engine_id：存在即返回（stale 不回退）/ 不存在→null / 旧行为（env→唯一→null）保留", () => {
  const st = stateMock();
  const selA = selectProbeFrame(st, { engine_id: "eng-a", env: {} });
  assert.equal(selA.engine_id, "eng-a");
  assert.equal(selA.frame.engine.decode_tps, 41.25);
  // 显式 stale 引擎：返回该引擎自身帧（stale=true），不借用 eng-a
  const selC = selectProbeFrame(st, { engine_id: "eng-c", env: { SM75_ENGINE_ID: "eng-a" } });
  assert.equal(selC.engine_id, "eng-c");
  assert.equal(selC.entry.stale, true);
  assert.equal(selC.frame.engine.decode_tps, 7.5);
  assert.equal(liveSummaryFromProbe(selC.frame, selC.entry).fresh, false, "stale 引擎 fresh=false");
  // 显式不存在 → null（不静默回退）
  assert.equal(selectProbeFrame(st, { engine_id: "ghost", env: { SM75_ENGINE_ID: "eng-a" } }), null);
  // 显式存在但无帧 → 返回空帧对象（stale/空），不回退
  const noFrame = selectProbeFrame({ engines: { a: { frame: frameA() }, z: {} } }, { engine_id: "z", env: {} });
  assert.equal(noFrame.engine_id, "z");
  assert.equal(noFrame.frame, null);
  // 旧行为：env 命中 / 唯一兜底 / 多引擎无 env → null
  assert.equal(selectProbeFrame(st, { env: { SM75_ENGINE_ID: "eng-b" } }).engine_id, "eng-b");
  assert.equal(selectProbeFrame({ engines: { only: { frame: frameA() } } }, { env: {} }).engine_id, "only");
  assert.equal(selectProbeFrame(st, { env: {} }), null);
});

test("ME3 resolveEngine：显式 > env > 唯一 > 第一引擎；显式不存在 unknown_engine；空 no_engine", () => {
  const st = stateMock();
  assert.equal(resolveEngine(st, { env: {} }).engine_id, "eng-a", "多引擎无 env → 第一在线引擎（按 engine_id 排序）");
  assert.equal(resolveEngine(st, { env: { SM75_ENGINE_ID: "eng-b" } }).engine_id, "eng-b");
  // PANEL-v32 §E ⑦：env 指向 stale 引擎（eng-c）不参与 env/自动选择 → 跳过并取第一个在线引擎 eng-a。
  assert.equal(resolveEngine(st, { env: { SM75_PROBE_ENGINE_ID: "eng-c" } }).engine_id, "eng-a", "stale 不参与 env 自动选择");
  assert.equal(resolveEngine(st, { engine_id: "eng-c", env: {} }).engine_id, "eng-c", "显式指定 stale 引擎仍返回该引擎");
  assert.equal(resolveEngine(st, { engine_id: "eng-b", env: { SM75_ENGINE_ID: "eng-a" } }).engine_id, "eng-b", "显式优先于 env");
  const unknown = resolveEngine(st, { engine_id: "ghost", env: { SM75_ENGINE_ID: "eng-a" } });
  assert.equal(unknown.error, "unknown_engine");
  assert.equal(unknown.engine_id, "ghost");
  assert.deepEqual(unknown.engines.map((e) => e.engine_id), ["eng-a", "eng-b", "eng-c"]);
  const single = { engines: { only: { frame: frameA(), stale: false } } };
  assert.equal(resolveEngine(single, { env: {} }).engine_id, "only");
  const empty = resolveEngine({ engines: {} }, { env: {} });
  assert.equal(empty.error, "no_engine");
  assert.equal(empty.engine_id, null);
  // env 指向不存在的引擎：不报 unknown，按 唯一/第一 兜底（与旧 selectProbeFrame 容错一致）
  assert.equal(resolveEngine(st, { env: { SM75_ENGINE_ID: "zz" } }).engine_id, "eng-a");
});

test("ME4 requestedEngineId：body.engine_id > query engine > header x-sm75-engine > 空", () => {
  const req = { url: "/api/x?engine=q1", headers: { "x-sm75-engine": "h1" } };
  assert.equal(requestedEngineId(req, { engine_id: "b1" }), "b1");
  assert.equal(requestedEngineId(req, {}), "q1");
  assert.equal(requestedEngineId({ url: "/api/x", headers: { "x-sm75-engine": "h1" } }, null), "h1");
  assert.equal(requestedEngineId({ url: "/api/x", headers: {} }, null), "");
  assert.equal(requestedEngineId({ url: "/api/x?engine=%20%20", headers: {} }, null), "");
});

test("ME5 liveSummaryFromProbe/hardwareFromProbe：null 帧安全 + stale 不回退", () => {
  const empty = liveSummaryFromProbe(null, { stale: true });
  assert.equal(empty.fresh, false);
  assert.equal(empty.prefill, null);
  assert.deepEqual(empty.gpus, []);
  const hwA = hardwareFromProbe(frameA(), { stale: false });
  const hwB = hardwareFromProbe(frameB(), { stale: false });
  assert.equal(hwA.gpus[0].temp, 41);
  assert.equal(hwB.gpus[0].temp, 82);
  assert.equal(hwA.p2p[0].read, 0);
  assert.equal(hwB.p2p[0].read, 3);
});

// ---------------- 2. model-access 按 engine 分开 ----------------

test("ME6 defaultAccessFromProbe/resolveActiveOpenAiTarget 按 engine_id 取各自 model_access（不混帧）", () => {
  const st = stateMock();
  const defA = defaultAccessFromProbe(st, { env: {}, engine_id: "eng-a" });
  const defB = defaultAccessFromProbe(st, { env: {}, engine_id: "eng-b" });
  assert.equal(defA.available, true);
  assert.equal(defA.engineId, "eng-a");
  assert.equal(defA.baseUrl, "http://10.0.0.11:40001/v1");
  assert.deepEqual(defA.models, ["model-a1", "model-a2"]);
  assert.equal(defB.engineId, "eng-b");
  assert.equal(defB.baseUrl, "http://10.0.0.22:40002/v1");
  assert.deepEqual(defB.models, ["model-b1"]);
  // 指定不存在引擎 → waiting-probe（不回退到另一个引擎）
  assert.deepEqual(defaultAccessFromProbe(st, { env: {}, engine_id: "ghost" }), { available: false, reason: "waiting-probe" });
  const store = fakeStore();
  const targetA = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "k", engine_id: "eng-a" });
  const targetB = resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "k", engine_id: "eng-b" });
  assert.equal(targetA.baseUrl, "http://10.0.0.11:40001/v1");
  assert.equal(targetA.model, "model-a1");
  assert.equal(targetB.baseUrl, "http://10.0.0.22:40002/v1");
  assert.equal(targetB.model, "model-b1");
});

test("ME7 active 按 engine 分键：set_default/custom/restore 只影响本引擎；无 engine_id 沿用旧全局键；旧全局记录可迁移读取", () => {
  const st = stateMock();
  const store = fakeStore();
  assert.equal(activeRecordId("eng-a"), "active:eng-a");
  assert.equal(activeRecordId(""), "active");
  assert.equal(getActive(store, { engine_id: "eng-a" }).mode, "default");
  setActiveDefault(store, { state: st, env: {}, engine_id: "eng-a", model: "model-a2" });
  setActiveDefault(store, { state: st, env: {}, engine_id: "eng-b" });
  assert.deepEqual(store.get("model-access", "active:eng-a"), { mode: "default", model: "model-a2" });
  assert.deepEqual(store.get("model-access", "active:eng-b"), { mode: "default", model: "model-b1" });
  assert.equal(store.get("model-access", "active"), null, "按引擎分开时不写旧全局键");
  assert.deepEqual(getActive(store, { engine_id: "eng-a" }), { mode: "default", model: "model-a2" });
  assert.deepEqual(getActive(store, { engine_id: "eng-b" }), { mode: "default", model: "model-b1" });
  // custom 仅 B
  saveConnection(store, {
    id: "gw", name: "公司网关", api: "openai-completions",
    baseUrl: "https://gw.example/v1", apiKey: "sk-test-const", models: ["gw-model"],
  });
  setActiveCustom(store, "gw", "gw-model", { engine_id: "eng-b" });
  assert.equal(getActive(store, { engine_id: "eng-b" }).mode, "custom");
  assert.equal(getActive(store, { engine_id: "eng-a" }).mode, "default");
  const pubA = publicState(st, store.list("model-connection"), store, { env: {}, engine_id: "eng-a" });
  const pubB = publicState(st, store.list("model-connection"), store, { env: {}, engine_id: "eng-b" });
  assert.deepEqual(pubA.active, { mode: "default", provider: "gpustack-engine", model: "model-a2" });
  assert.deepEqual(pubB.active, { mode: "custom", provider: "gw", model: "gw-model" });
  assert.ok(!JSON.stringify(pubB).includes("sk-test-const"), "publicState 不泄 Key");
  // restore 仅 A
  restoreActiveDefault(store, { engine_id: "eng-a" });
  assert.deepEqual(getActive(store, { engine_id: "eng-a" }), { mode: "default" });
  assert.equal(getActive(store, { engine_id: "eng-b" }).mode, "custom");
  // 删除连接 → 按引擎 active 自愈回 default（reconcileActive），A 不受影响
  deleteConnection(store, "gw");
  assert.deepEqual(reconcileActive(store, { engine_id: "eng-b" }), { mode: "default" });
  assert.deepEqual(getActive(store, { engine_id: "eng-b" }), { mode: "default" });
  const pubB2 = publicState(st, store.list("model-connection"), store, { env: {}, engine_id: "eng-b" });
  assert.deepEqual(pubB2.active, { mode: "default", provider: "gpustack-engine", model: "model-b1" });
  // 旧全局键（单引擎升级兼容）：无引擎分键记录时回退读取 "active"
  const legacy = fakeStore();
  legacy.put("model-access", "active", { mode: "default", model: "legacy-model" });
  assert.deepEqual(getActive(legacy, { engine_id: "eng-new" }), { mode: "default", model: "legacy-model" });
  // 无 engine_id 调用保持旧全局键行为
  setActiveDefault(legacy, { state: st, env: { SM75_ENGINE_ID: "eng-a" }, model: "model-a1" });
  assert.deepEqual(legacy.get("model-access", "active"), { mode: "default", model: "model-a1" });
  assert.deepEqual(getActive(legacy), { mode: "default", model: "model-a1" });
  // resolveActiveModelAccess 分引擎解析
  const rA = resolveActiveModelAccess(st, store, { env: {}, engine_id: "eng-a" });
  const rB = resolveActiveModelAccess(st, store, { env: {}, engine_id: "eng-b" });
  assert.equal(rA.model, "model-a1");
  assert.equal(rB.model, "model-b1");
  // chatModelsResponse 各引擎只列自己的引擎模型
  const respA = chatModelsResponse({ defaultAccess: pubA.default, active: pubA.active, connections: store.list("model-connection") });
  const respB = chatModelsResponse({ defaultAccess: pubB2.default, active: pubB2.active, connections: store.list("model-connection") });
  assert.deepEqual(respA.models.map((m) => m.value), ["model-a1", "model-a2"]);
  assert.deepEqual(respB.models.map((m) => m.value), ["model-b1"]);
});

// ---------------- 3. 真实 HTTP：多引擎 API 不混帧 ----------------

const PROBE_TOKEN = "multi-engine-probe-token";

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

async function startPanel(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-multi-"));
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
  const get = async (p, engine) => {
    const headers = { ...authHeaders };
    if (engine) headers["x-sm75-engine"] = engine;
    const r = await fetch(base + p, { headers });
    const text = await r.text();
    let d = null;
    try { d = JSON.parse(text); } catch {}
    return { status: r.status, d, text };
  };
  const post = async (p, body, engine, probe = false) => {
    const headers = { "Content-Type": "application/json" };
    if (probe) headers.Authorization = "Bearer " + PROBE_TOKEN;
    else headers.Authorization = "Bearer " + key;
    if (engine) headers["x-sm75-engine"] = engine;
    const r = await fetch(base + p, { method: "POST", headers, body: JSON.stringify(body) });
    const text = await r.text();
    let d = null;
    try { d = JSON.parse(text); } catch {}
    return { status: r.status, d, text };
  };
  const stop = async () => {
    try { child.kill(); } catch {}
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 2000);
      child.once("exit", () => { clearTimeout(t); resolve(); });
    });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  return { base, dir, key, child, get, post, stop, output: () => output };
}

test("ME8 HTTP 多引擎：各 API 指定 engine=A/B 返回各自数据（不混帧），非法/不存在明确错误，单引擎兼容", { timeout: 40000 }, async () => {
  const panel = await startPanel();
  const { get, post } = panel;
  try {
    // --- 单引擎阶段（旧行为兼容）：仅上报 eng-a ---
    let r = await post("/api/engine/v1/report", frameA(), null, true);
    assert.equal(r.status, 200);
    r = await get("/console-api/hardware");
    assert.equal(r.status, 200);
    assert.equal(r.d.engine_id, "eng-a");
    assert.equal(r.d.gpus[0].usedMiB, 1111);
    r = await get("/console-api/live-summary");
    assert.equal(r.d.engine_id, "eng-a");
    assert.equal(r.d.decode, 41.25);
    r = await get("/console-api/system");
    assert.equal(r.d.engine_id, "eng-a");
    assert.equal(r.d.gpus[0].temp, 41);

    // --- 多引擎：上报 eng-b 与过期 eng-c ---
    assert.equal((await post("/api/engine/v1/report", frameB(), null, true)).status, 200);
    assert.equal((await post("/api/engine/v1/report", frameStaleC(), null, true)).status, 200);

    // state：全部引擎元数据 + 选中引擎
    r = await get("/console-api/engine/v1/state?engine=eng-b");
    assert.equal(r.status, 200);
    assert.equal(r.d.selected_engine_id, "eng-b");
    assert.equal(r.d.selected.engine_id, "eng-b");
    assert.equal(r.d.selected.model, "model-b");
    assert.deepEqual(r.d.engine_list.map((e) => e.engine_id), ["eng-a", "eng-b", "eng-c"]);
    assert.equal(r.d.engine_list.find((e) => e.engine_id === "eng-c").stale, true);
    assert.equal(r.d.engine_list.find((e) => e.engine_id === "eng-a").online, true);
    // state 无 engine 参数 → env 未设 → 第一引擎 eng-a
    r = await get("/console-api/engine/v1/state");
    assert.equal(r.d.selected_engine_id, "eng-a");

    // hardware：A / B / stale C / 非法
    r = await get("/console-api/hardware?engine=eng-a");
    assert.equal(r.d.engine_id, "eng-a");
    assert.equal(r.d.gpus[0].temp, 41);
    assert.equal(r.d.gpus[0].usedMiB, 1111);
    assert.equal(r.d.engine.model, "model-a");
    assert.ok(!r.text.includes("12222") && !r.text.includes("model-b1"), "engine=A 不混入 B 数据");
    r = await get("/console-api/hardware?engine=eng-b");
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.gpus[0].temp, 82);
    assert.equal(r.d.gpus[0].usedMiB, 12222);
    assert.equal(r.d.engine.model, "model-b");
    assert.ok(!r.text.includes("1111,") && !r.text.includes("model-a"), "engine=B 不混入 A 数据");
    // header 备选方式
    r = await get("/console-api/hardware", "eng-b");
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.gpus[0].temp, 82);
    // p2p=1 也按选中引擎
    r = await get("/console-api/hardware?p2p=1&engine=eng-b");
    assert.equal(r.status, 200);
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.p2p[0].read, 3);
    assert.ok(r.text.includes("B-topo") && !r.text.includes("A-topo"), "P2P/topology 只取选中引擎");
    r = await get("/console-api/hardware?p2p=1&engine=eng-a");
    assert.equal(r.d.p2p[0].read, 0);
    assert.ok(r.text.includes("A-topo") && !r.text.includes("B-topo"));
    // 选中 stale 引擎：返回该引擎 stale 数据，绝不回退到 A/B
    r = await get("/console-api/hardware?engine=eng-c");
    assert.equal(r.status, 200);
    assert.equal(r.d.engine_id, "eng-c");
    assert.equal(r.d.stale, true);
    assert.equal(r.d.gpus[0].temp, 99);
    assert.equal(r.d.engine.stale, true);
    // 非法 engine：明确 404，不回退其它引擎
    r = await get("/console-api/hardware?engine=ghost");
    assert.equal(r.status, 404);
    assert.equal(r.d.error, "engine_not_found");
    assert.equal(r.d.engine_id, "ghost");

    // live-summary：A / B / stale C / 非法
    r = await get("/console-api/live-summary?engine=eng-a");
    assert.equal(r.d.engine_id, "eng-a");
    assert.equal(r.d.decode, 41.25);
    assert.equal(r.d.prefill, 1111.5);
    assert.equal(r.d.fresh, true);
    assert.equal(r.d.engine.model, "model-a");
    r = await get("/console-api/live-summary?engine=eng-b");
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.decode, 96.5);
    assert.equal(r.d.prefill, 2222.5);
    assert.equal(r.d.powerState.mode, "idle");
    r = await get("/console-api/live-summary?engine=eng-c");
    assert.equal(r.status, 200);
    assert.equal(r.d.engine_id, "eng-c");
    assert.equal(r.d.fresh, false);
    assert.equal(r.d.decode, null, "stale 引擎不借用其它引擎吞吐");
    assert.equal(r.d.prefill, null);
    assert.deepEqual(r.d.gpus, []);
    assert.equal(r.d.engine.stale, true);
    assert.ok(!r.text.includes("96.5") && !r.text.includes("41.25"), "stale 引擎响应不含 A/B 数据");
    r = await get("/console-api/live-summary?engine=ghost");
    assert.equal(r.status, 404);
    assert.equal(r.d.error, "engine_not_found");

    // system：A / B 各自 GPU
    r = await get("/console-api/system?engine=eng-a");
    assert.equal(r.d.engine_id, "eng-a");
    assert.equal(r.d.gpus[0].temp, 41);
    assert.equal(r.d.engineModel, "model-a");
    r = await get("/console-api/system?engine=eng-b");
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.gpus[0].temp, 82);
    assert.equal(r.d.engineModel, "model-b");
    assert.notEqual(r.d.engineModel, "model-a");

    // model-access：default 按引擎；active 按引擎分开
    r = await get("/console-api/model-access?engine=eng-a");
    assert.equal(r.status, 200);
    assert.equal(r.d.engine_id, "eng-a");
    assert.equal(r.d.default.available, true);
    assert.equal(r.d.default.engineId, "eng-a");
    assert.equal(r.d.default.baseUrl, "http://10.0.0.11:40001/v1");
    assert.deepEqual(r.d.default.models, ["model-a1", "model-a2"]);
    assert.equal(r.d.active.model, "model-a1");
    r = await get("/console-api/model-access?engine=eng-b");
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.default.baseUrl, "http://10.0.0.22:40002/v1");
    assert.deepEqual(r.d.default.models, ["model-b1"]);
    assert.equal(r.d.active.model, "model-b1");
    assert.ok(!r.text.includes("model-a1") && !r.text.includes("10.0.0.11"), "engine=B 的 model-access 不含 A 数据");
    r = await get("/console-api/model-access?engine=ghost");
    assert.equal(r.status, 404);
    assert.equal(r.d.error, "engine_not_found");
    // set_default 只改 A
    r = await post("/console-api/model-access", { action: "set_default", engine_id: "eng-a", model: "model-a2" });
    assert.equal(r.status, 200);
    assert.equal(r.d.active.model, "model-a2");
    assert.equal(r.d.engine_id, "eng-a");
    r = await get("/console-api/model-access?engine=eng-b");
    assert.equal(r.d.active.model, "model-b1", "A 的 active 不影响 B");
    // 用户连接全局共享；set_custom 只改 B
    r = await post("/console-api/chat-models", { action: "save", connection: {
      id: "gw", name: "公司网关", api: "openai-completions",
      baseUrl: "https://gw.example/v1", apiKey: "sk-test-const", models: ["gw-model"],
    } });
    assert.equal(r.status, 200);
    r = await post("/console-api/model-access", { action: "set_custom", engine_id: "eng-b", provider: "gw", model: "gw-model" });
    assert.equal(r.status, 200);
    assert.equal(r.d.active.mode, "custom");
    assert.ok(!r.text.includes("sk-test-const"), "响应不泄 Key");
    r = await get("/console-api/model-access?engine=eng-a");
    assert.deepEqual(r.d.active, { mode: "default", provider: "gpustack-engine", model: "model-a2" });
    r = await get("/console-api/model-access?engine=eng-b");
    assert.deepEqual(r.d.active, { mode: "custom", provider: "gw", model: "gw-model" });

    // chat-models：引擎模型来自选中引擎，active 跟随引擎
    r = await get("/console-api/chat-models?engine=eng-a");
    assert.equal(r.status, 200);
    assert.equal(r.d.engine_id, "eng-a");
    assert.ok(r.d.models.some((m) => m.value === "model-a1"));
    assert.ok(r.d.models.some((m) => m.value === "model-a2"));
    assert.ok(!r.text.includes("model-b1"), "chat-models(A) 不含 B 引擎模型");
    assert.equal(r.d.activeValue, "model-a2");
    r = await get("/console-api/chat-models?engine=eng-b");
    assert.equal(r.d.engine_id, "eng-b");
    assert.ok(r.d.models.some((m) => m.value === "model-b1"));
    assert.ok(r.d.models.some((m) => m.value === "gw:gw-model"));
    assert.ok(!r.text.includes("model-a1") && !r.text.includes("model-a2"), "chat-models(B) 不含 A 引擎模型");
    assert.equal(r.d.activeValue, "gw:gw-model");
    r = await get("/console-api/chat-models?engine=ghost");
    assert.equal(r.status, 404);
    assert.equal(r.d.error, "engine_not_found");
    // restore_default 只改 B；随后删连接 → A 自愈
    r = await post("/console-api/model-access", { action: "restore_default", engine_id: "eng-b" });
    assert.equal(r.d.active.mode, "default");
    assert.equal(r.d.active.model, "model-b1");
    r = await get("/console-api/model-access?engine=eng-a");
    assert.equal(r.d.active.model, "model-a2");
    r = await post("/console-api/model-access", { action: "set_custom", engine_id: "eng-a", provider: "gw", model: "gw-model" });
    assert.equal(r.d.active.mode, "custom");
    r = await post("/console-api/chat-models", { action: "delete", id: "gw" });
    assert.equal(r.status, 200);
    r = await get("/console-api/model-access?engine=eng-a");
    assert.deepEqual(r.d.active, { mode: "default", provider: "gpustack-engine", model: "model-a1" });

    // 命令定向：只入指定/选中引擎队列，不广播
    r = await post("/console-api/engine/v1/command", { op: "p8", engine_id: "eng-a" });
    assert.equal(r.status, 200);
    assert.equal(r.d.ok, true);
    assert.equal(r.d.engine_id, "eng-a");
    const cmdId = r.d.id;
    r = await get("/console-api/engine/v1/state");
    assert.equal(r.d.engines["eng-a"].pending_commands, 1);
    assert.equal(r.d.engines["eng-b"].pending_commands, 0, "命令不广播到 eng-b");
    assert.equal(r.d.engines["eng-c"].pending_commands, 0);
    // eng-b 上报下一帧：拿不到 eng-a 的命令
    r = await post("/api/engine/v1/report", frameB({ seq: 2 }), null, true);
    assert.deepEqual(r.d.commands, [], "eng-b 上报不能取走 eng-a 队列命令");
    // eng-a 上报下一帧：收到自己的 p8
    r = await post("/api/engine/v1/report", frameA({ seq: 2 }), null, true);
    assert.equal(r.d.commands.length, 1);
    assert.equal(r.d.commands[0].id, cmdId);
    assert.equal(r.d.commands[0].op, "p8");
    // query ?engine= 定向到 eng-b（body 无 engine_id）
    r = await post("/console-api/engine/v1/command?engine=eng-b", { op: "active" });
    assert.equal(r.status, 200);
    assert.equal(r.d.engine_id, "eng-b");
    r = await get("/console-api/engine/v1/state");
    assert.equal(r.d.engines["eng-b"].pending_commands, 1);
    assert.equal(r.d.engines["eng-a"].pending_commands, 0, "p8 已在下发中，且 active 只入 eng-b");
    // 未知 engine_id → 400 unknown_engine（不入任何队列）
    r = await post("/console-api/engine/v1/command", { op: "p8", engine_id: "ghost" });
    assert.equal(r.status, 400);
    assert.equal(r.d.ok, false);
    assert.equal(r.d.error, "unknown_engine");
    // 无 engine 指定 → 默认第一引擎 eng-a（不广播）
    r = await post("/console-api/engine/v1/command", { op: "active" });
    assert.equal(r.status, 200);
    assert.equal(r.d.engine_id, "eng-a");
    r = await get("/console-api/engine/v1/state");
    assert.equal(r.d.engines["eng-a"].pending_commands, 1);
    assert.equal(r.d.engines["eng-b"].pending_commands, 1, "默认命令不落到 eng-b");
  } finally {
    await panel.stop();
  }
});

test("ME9 HTTP env SM75_ENGINE_ID 指定默认引擎（无显式 engine 参数时用 env）", { timeout: 40000 }, async () => {
  const panel = await startPanel({ SM75_ENGINE_ID: "eng-b" });
  const { get, post } = panel;
  try {
    await post("/api/engine/v1/report", frameA(), null, true);
    await post("/api/engine/v1/report", frameB(), null, true);
    let r = await get("/console-api/hardware");
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.gpus[0].temp, 82);
    r = await get("/console-api/live-summary");
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.decode, 96.5);
    r = await get("/console-api/model-access");
    assert.equal(r.d.engine_id, "eng-b");
    assert.equal(r.d.default.baseUrl, "http://10.0.0.22:40002/v1");
    r = await post("/console-api/engine/v1/command", { op: "p8" });
    assert.equal(r.d.engine_id, "eng-b", "env 指定的默认引擎接收命令");
  } finally {
    await panel.stop();
  }
});

// ---------------- 4. 前端：选择器/徽标/带 engine 参数请求 ----------------

test("ME10 前端静态断言：引擎选择器与徽标存在；切换发带 engine 参数的请求；显示当前引擎；iframe/测试页按 engine 重建", () => {
  // index.html：选择器 + 徽标（顶栏固定位置）
  assert.ok(htmlSrc.includes('id="enginePicker"'), "index.html 缺引擎选择器容器");
  assert.ok(htmlSrc.includes('id="engineSelect"'), "index.html 缺引擎选择器 select");
  assert.ok(htmlSrc.includes('id="engineBadge"'), "index.html 缺当前引擎徽标");
  assert.ok(htmlSrc.includes('aria-label="切换当前引擎"') || htmlSrc.includes('title="切换当前引擎"'), "选择器可访问标签");
  // app.js：选择器数据来自 /api/engine/v1/state；选中引擎持久化 URL ?engine= / localStorage
  assert.ok(appSrc.includes('"/console-api/engine/v1/state"'), "app.js 取引擎列表接口");
  assert.ok(appSrc.includes("engine_list"), "app.js 消费 engine_list");
  assert.ok(appSrc.includes("selected_engine_id"), "app.js 消费 selected_engine_id");
  assert.ok(appSrc.includes('localStorage.getItem("sm75-engine-id")'), "刷新保持（localStorage）");
  assert.ok(appSrc.includes("url.searchParams.set(\"engine\""), "URL ?engine= 可分享");
  assert.ok(appSrc.includes("history.replaceState"), "切换写回地址栏");
  // 切换发带 engine 参数的请求：GET 追加 ?engine=<id>，POST/全部带 x-sm75-engine 头
  assert.ok(appSrc.includes('"?engine=" + encodeURIComponent') || appSrc.includes('"&engine=" + encodeURIComponent'), "GET 带 engine 参数");
  // PANEL-v32 §C：引擎选择器只切性能监控/硬件/指标；测试页 iframe 改按配置卡片（&card=），切引擎不重建。
  assert.ok(!appSrc.includes('"&engine=" + encodeURIComponent(engineId)'), "benchmark iframe src 不再带 engine 参数（PANEL-v32）");
  assert.ok(appSrc.includes('"&card=" + encodeURIComponent(_testCard.id)'), "benchmark iframe src 带配置卡片 card 参数");
  assert.ok(appSrc.includes('"x-sm75-engine"'), "请求带 x-sm75-engine 头");
  for (const p of ["/console-api/hardware", "/console-api/live-summary", "/console-api/system", "/console-api/model-access", "/console-api/chat-models", "/console-api/engine/v1/state", "/console-api/engine/v1/command"]) {
    assert.ok(appSrc.includes(`"${p}"`), `app.js 引擎相关接口在册: ${p}`);
  }
  assert.ok(appSrc.includes("ENGINE_SCOPED_PATHS"), "引擎作用域接口白名单");
  assert.ok(appSrc.includes("switchEngine"), "切换处理函数");
  assert.ok(appSrc.includes("applyEngineSwitch"), "切换后重载当前页数据");
  assert.ok(appSrc.includes("refreshEngines"), "刷新引擎列表");
  assert.ok(appSrc.includes("paintEngineSelector"), "绘制选择器/徽标");
  // 显示当前引擎：徽标文本含 engine_id/model/在线状态/更新时间；页面标题只显示页面名（Q87/A31 去重）
  assert.ok(appSrc.includes("meta.engine_id"), "徽标显示 engine_id");
  assert.ok(appSrc.includes('meta.stale ? "离线/过期" : "在线"'), "徽标显示在线/过期");
  assert.ok(appSrc.includes("formatEngineTime(meta.updatedAt)"), "徽标显示更新时间");
  assert.ok(appSrc.includes("引擎不存在："), "非法 engine 有明确提示");
  assert.ok(appSrc.includes('$("title").textContent = routeTitles[id];'), "页面标题只显示页面名（不再拼引擎）");
  assert.ok(!appSrc.includes('routeTitles[id] + (engineId ? " · " + engineId : "")'), "页面标题不再拼接 · engineId（与徽标重复）");
  // Q112/A57：引擎展示单源（engine_id===model 只显一个）；完整 id/model/runtime/时间进 title。
  assert.ok(appSrc.includes("const view = engineBadgeView(meta, { multi: rows.length > 1 });"), "徽标经 engineBadgeView 单源去重");
  assert.ok(appSrc.includes("badge.title = view.title"), "徽标完整信息进 title");
  assert.ok(appSrc.includes("const option = new Option(engineSelectLabel(e, { multi: rows.length > 1 }), e.engine_id);"), "下拉选项去重（单引擎显示唯一引擎，多引擎同名只显一个）");
  assert.ok(appSrc.includes('"切换当前引擎（共 " + rows.length + " 个引擎）：" + current'), "多引擎下拉 title 含当前引擎完整 id");
  // 页面切引擎刷新/重建：监控 iframe 带 engine；测试页 iframe 改按配置卡片（切引擎不重建）；工作台 iframe 不随引擎重载
  assert.ok(appSrc.includes("monitorEngineQuery"), "监控 iframe 带 engine");
  assert.ok(appSrc.includes('route("monitor") + monitorEngineQuery()'), "监控 iframe src 按引擎重建");
  const applySwitchBlock = appSrc.slice(appSrc.indexOf("async function applyEngineSwitch()"), appSrc.indexOf("async function switchEngine("));
  assert.ok(applySwitchBlock.includes('$("monitorFrame")'), "引擎切换仅重建监控 iframe");
  assert.ok(!applySwitchBlock.includes("benchFrame-"), "引擎切换不再清 benchFrame-* src（不打断测速/不掉历史）");
  assert.ok(!applySwitchBlock.includes('"/harness-ui/"'), "引擎切换不再重载工作台 iframe");
  assert.ok(!appSrc.includes('native.src = "/harness-ui/"'), "工作台 iframe 不再随引擎切换重载（仅首次创建/重试）");
  // live-summary 轮询按选中引擎
  assert.ok(liveSrc.includes("engineId = () =>"), "live-summary 支持 engineId getter");
  assert.ok(liveSrc.includes('query.push("engine=" + encodeURIComponent(selectedEngine))'), "live-summary 请求带 engine 参数");
  assert.ok(liveSrc.includes("const sameEngine"), "轮询响应校验引擎未切换");
  // 样式：选择器/徽标/多引擎高亮
  assert.ok(styleSrc.includes(".engine-picker"), "style.css 含选择器样式");
  assert.ok(styleSrc.includes('.engine-badge[data-state="stale"]'), "style.css 含 stale 徽标样式");
  assert.ok(styleSrc.includes('.engine-badge[data-multi="1"]'), "style.css 含多引擎高亮");
});

test("ME12 测试页代理按 engine 定向：/bench-app/<type>/model/v1/* 转发与页面注入随 engine 切换（mock 上游）", { timeout: 20000 }, async () => {
  const listen = (server) => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const close = (server) => new Promise((resolve) => server.close(() => resolve()));
  const mockUpstream = async () => {
    const seen = [];
    const server = http.createServer((req, res) => {
      seen.push({ method: req.method, url: req.url, headers: req.headers });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "up-model" }] }));
    });
    const port = await listen(server);
    return { server, port, seen };
  };
  const backend = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><head></head><body>page</body></html>");
  });
  const backendPort = await listen(backend);
  const upA = await mockUpstream();
  const upB = await mockUpstream();
  const st = {
    engines: {
      "eng-a": { frame: frameA({ model_access: { ...ma(`http://127.0.0.1:${upA.port}/v1`, ["model-a1"], TS_A), hasKey: true } }), stale: false },
      "eng-b": { frame: frameB({ model_access: { ...ma(`http://127.0.0.1:${upB.port}/v1`, ["model-b1"], TS_B), hasKey: true } }), stale: false },
    },
  };
  const store = fakeStore();
  store.put("extension", "speedtest", { enabled: true });
  store.put("extension", "sql", { enabled: true });
  const ot = new OriginalTests("/nonexistent-root", store, "legacy-engine-key", {
    engineUrl: `http://127.0.0.1:${upA.port}`,
    external: true,
    activeTarget: () => resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "legacy-key" }),
    activeTargetFor: (engineId) => resolveActiveOpenAiTarget(st, store, { env: {}, apiKey: "engine-key-for-test", engine_id: engineId || undefined }),
  });
  ot.ready = () => true;
  ot.start = async () => {};
  ot.port = () => backendPort;
  const panel = http.createServer((req, res) => {
    const m = req.url.match(/^\/bench-app\/(speedtest|sql)(\/.*)$/);
    if (!m) { res.writeHead(404); res.end(); return; }
    Promise.resolve(ot.handle(req, res, {
      type: m[1],
      suffix: m[2],
      profile: { args: ["/models/x", "--served-model-name", "m-arg"] },
      ip: "127.0.0.1",
    })).catch((e) => { if (!res.headersSent) res.writeHead(500); res.end(String(e?.message || e)); });
  });
  const panelPort = await listen(panel);
  const base = `http://127.0.0.1:${panelPort}`;
  try {
    // 1) 上游转发：engine=eng-a → upA；engine=eng-b → upB；转发路径已剥离 engine 查询参数
    let r = await fetch(base + "/bench-app/speedtest/model/v1/models?engine=eng-a");
    assert.equal(r.status, 200);
    assert.equal(upA.seen.at(-1).url, "/v1/models");
    assert.equal(upA.seen.at(-1).headers.authorization, "Bearer engine-key-for-test");
    assert.equal(upB.seen.length, 0, "eng-a 不触达 eng-b 上游");
    r = await fetch(base + "/bench-app/sql/model/v1/chat/completions?engine=eng-b", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "model-b1", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(r.status, 200);
    assert.equal(upB.seen.at(-1).url, "/v1/chat/completions", "转发后端时剥离 engine 参数");
    assert.equal(upB.seen.at(-1).headers.authorization, "Bearer engine-key-for-test");
    assert.equal(upA.seen.length, 1, "eng-b 不触达 eng-a 上游");
    // 2) 页面注入：各引擎 HTML 注入自己的模型/地址，并带 fetch 包装（页面请求自动带 engine 参数）
    r = await fetch(base + "/bench-app/speedtest/?engine=eng-b");
    let html = await r.text();
    assert.ok(html.includes("data-sm75-engine-fetch"), "注入 engine 参数 fetch 包装");
    assert.ok(html.includes("eng-b"), "页面带引擎 id");
    assert.ok(html.includes("model-b1"), "页面注入 B 引擎模型");
    assert.ok(html.includes(`http://127.0.0.1:${upB.port}/v1/chat/completions`), "页面注入 B 引擎地址");
    assert.ok(!html.includes("model-a1") && !html.includes(`127.0.0.1:${upA.port}`), "eng-b 页面不含 A 引擎数据");
    r = await fetch(base + "/bench-app/sql/sql_benchmark.html?engine=eng-a");
    html = await r.text();
    assert.ok(html.includes("data-sm75-engine-fetch"));
    assert.ok(html.includes("model-a1"), "SQL 页面注入 A 引擎模型");
    assert.ok(!html.includes("model-b1"), "eng-a 页面不含 B 引擎模型");
  } finally {
    await close(panel);
    await close(backend);
    await close(upA.server);
    await close(upB.server);
  }
});

test("ME11 服务端/测试代理静态断言：请求引擎统一解析；bench-app 代理按 engine 定向；直读仅无引擎兜底", () => {
  assert.ok(serverSrc.includes("requestEngine(req"), "server 统一解析当前请求引擎");
  assert.ok(serverSrc.includes("function requestEngine(req, payload)"), "请求引擎解析 helper");
  assert.ok(serverSrc.includes("engine_not_found"), "非法引擎明确 404");
  assert.ok(serverSrc.includes("engine_list"), "state 返回全部引擎元数据");
  assert.ok(serverSrc.includes("activeTargetFor: (engineId, cardId) => activeOpenAiTarget(cardId || undefined)"), "PANEL-v32：OriginalTests 注入配置卡片 target resolver（cardId 优先）");
  assert.ok(serverSrc.includes("const _chatCard = activeOpenAiTarget()"), "快速会话默认接入＝默认配置卡片");
  assert.ok(serverSrc.includes("benchModelContext(false,_blCard)"), "BenchLocal 当前模型按配置卡片（?card=）");
  assert.ok(serverSrc.includes("benchModelContext(true, _blRunCard)"), "BenchLocal 启动上下文按配置卡片（card_id）");
  assert.ok(serverSrc.includes("requestEngine(req, b)"), "model-access/command POST 按 body/query/header 解析引擎");
  // 直读兜底：硬件直读只在无任何引擎时使用（有引擎时始终返回探针分支）
  const hwAt = serverSrc.indexOf('if (u.pathname === "/api/hardware")');
  const hwBlock = serverSrc.slice(hwAt, hwAt + 1300);
  assert.ok(hwBlock.includes("if (eng.engine_id)"), "有引擎走选中引擎帧");
  assert.ok(hwBlock.includes("return json(res, await hardware(u.searchParams.get(\"p2p\") === \"1\"))"), "无引擎时本机直读兜底保留");
  // 命令不广播：只 enqueue 解析出的单个 eid
  const cmdAt = serverSrc.indexOf('"/api/engine/v1/command"');
  const cmdBlock = serverSrc.slice(cmdAt, cmdAt + 1400);
  assert.ok(cmdBlock.includes("const _ce = requestEngine(req, payload)"), "命令路由解析选中/指定引擎");
  assert.ok(cmdBlock.includes("engineReport.enqueue(\n        eid") || cmdBlock.includes("engineReport.enqueue(eid"), "只入单个引擎队列");
  assert.ok(!cmdBlock.includes("for (const id of ids)"), "命令不得广播到全部引擎");
  // original-tests：页面请求带 engine 参数（iframe 注入 + fetch 包装），转发后端前剥离
  assert.ok(originalSrc.includes("engineParamScript"), "测试页注入 engine 参数脚本");
  assert.ok(originalSrc.includes("data-sm75-engine-fetch"), "fetch 包装标记");
  assert.ok(originalSrc.includes("let fwdSuffix=rawSuffix"), "转发后端前剥离 engine/card 参数");
  assert.ok(originalSrc.includes("modelUpstream(eng,card)"), "上游转发按引擎/配置卡片选 target");
  assert.ok(originalSrc.includes("this.currentTarget(profile,eng,card)"), "测试页注入默认值按引擎/配置卡片");
});
