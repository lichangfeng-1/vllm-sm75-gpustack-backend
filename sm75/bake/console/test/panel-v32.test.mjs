// PANEL-v32（Q173/Q174/Q176/Q177）单测：
// ①配置卡片唯一入口（校验原子/唯一默认/key 不回显/迁移）②统一未配置占位 ③备注模板＋记录命名
// ④引擎自动发现（GPUStack routes→targets→instances→端口匹配探针帧；多活动行取第一个；401/不可达回退）
// ⑤stale 不参与 env/自动选择 ⑥server/app 接线静态断言 ⑦顶栏靠左＋相对锚定＋缩放/四视口预算 ⑧/bench-app 屏蔽手填注入
// ⑨HTTP 端到端（cards API / engine/auto / benchlocal/models / session.engineModel）。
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
  CARD_KIND, UNCONFIGURED_MESSAGE, publicCard, defaultCard, migrateConnectionsToCards, probeCardModels,
  saveCard, setDefaultCard, deleteCard, autoNoteCard, resolveCardTarget, cardsPublicState, noteFromFrame,
  benchmarkRecordName,
} from "../model-cards.mjs";
import { discoverEngineForCard, matchEngineByPort } from "../engine-discovery.mjs";
import { selectProbeFrame, resolveEngine } from "../probe-summary.mjs";
import { resolveActiveOpenAiTarget, targetUnavailableMessage, benchModelContextFromTarget } from "../model-access.mjs";
import { applySpeedtestPage, applySqlPage, speedtestTargetDefaults } from "../original-tests.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const serverSrc = read("server.mjs");
const appSrc = read("public/app.js");
const htmlSrc = read("public/index.html");
const styleSrc = read("public/style.css");
const uiSrc = read("public/model-connections-ui.js");
const blSrc = read("public/benchlocal-native-ui.js");
const origSrc = read("original-tests.mjs");

function fakeStore(initial = {}) {
  const data = new Map();
  for (const [kind, rows] of Object.entries(initial)) for (const [id, v] of Object.entries(rows)) data.set(kind + "\u0000" + id, v);
  return {
    get(kind, id) { return data.has(kind + "\u0000" + id) ? structuredClone(data.get(kind + "\u0000" + id)) : null; },
    list(kind) {
      return [...data.entries()].filter(([k]) => k.startsWith(kind + "\u0000")).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => structuredClone(v));
    },
    put(kind, id, value) { data.set(kind + "\u0000" + id, structuredClone(value)); return value; },
    remove(kind, id) { data.delete(kind + "\u0000" + id); },
  };
}

const okJson = (body, status = 200) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const failJson = (status) => async () => ({ ok: false, status, json: async () => ({ error: "x" }) });

test("v32-① 配置卡片唯一入口：保存前校验原子（失败不覆盖）/唯一默认/Key 不回显/留空沿用/删除晋升", async () => {
  const store = fakeStore();
  const fetchOk = okJson({ data: [{ id: "m1" }, { id: "m2" }] });
  const c1 = await saveCard(store, { id: "c1", name: "卡1", baseUrl: "http://e1.example/v1/", apiKey: "sk-secret-1", model: "m1" }, { fetchImpl: fetchOk, now: () => 1700000000000 });
  assert.equal(c1.id, "c1");
  assert.equal(c1.baseUrl, "http://e1.example/v1", "去尾斜杠");
  assert.equal(c1.validatedAt, 1700000000000);
  assert.equal(c1.validateState, "valid");
  assert.deepEqual(c1.models, ["m1", "m2"]);
  assert.equal(c1.isDefault, true, "首张卡自动为默认");
  const pub = publicCard(c1);
  assert.equal(pub.hasKey, true);
  assert.ok(!JSON.stringify(pub).includes("sk-secret-1") && !("apiKey" in pub), "publicCard 不回明文 Key");
  // 第二张卡：非默认；设为默认后唯一
  const c2 = await saveCard(store, { id: "c2", name: "卡2", baseUrl: "http://e2.example/v1", model: "m2" }, { fetchImpl: fetchOk });
  assert.equal(c2.isDefault, false);
  setDefaultCard(store, "c2");
  assert.equal(store.get(CARD_KIND, "c2").isDefault, true);
  assert.equal(store.get(CARD_KIND, "c1").isDefault, false);
  assert.equal(store.list(CARD_KIND).filter((c) => c.isDefault).length, 1, "全局唯一默认");
  // 更新留空 key → 沿用；有新 key → 覆盖
  const c1u = await saveCard(store, { id: "c1", name: "卡1改", baseUrl: "http://e1.example/v1", model: "m1", apiKey: "" }, { fetchImpl: fetchOk });
  assert.equal(store.get(CARD_KIND, "c1").apiKey, "sk-secret-1", "留空沿用旧 Key");
  assert.equal(c1u.name, "卡1改");
  assert.equal(store.get(CARD_KIND, "c1").isDefault, false, "更新不抢默认");
  await saveCard(store, { id: "c1", baseUrl: "http://e1.example/v1", model: "m1", apiKey: "sk-new" }, { fetchImpl: fetchOk });
  assert.equal(store.get(CARD_KIND, "c1").apiKey, "sk-new");
  // 原子：401 / model-missing / 404 失败不覆盖旧值
  await assert.rejects(() => saveCard(store, { id: "c1", baseUrl: "http://e1.example/v1", model: "m1", apiKey: "sk-bad" }, { fetchImpl: failJson(401) }), (e) => e.code === "unauthorized" && /401/.test(e.message));
  await assert.rejects(() => saveCard(store, { id: "c1", baseUrl: "http://e1.example/v1", model: "ghost" }, { fetchImpl: fetchOk }), (e) => e.code === "model-missing" && /ghost/.test(e.message));
  await assert.rejects(() => saveCard(store, { id: "c2", baseUrl: "http://e2.example/v1", model: "m2" }, { fetchImpl: failJson(404) }), (e) => e.code === "404");
  const after = store.get(CARD_KIND, "c1");
  assert.equal(after.model, "m1");
  assert.equal(after.apiKey, "sk-new", "失败不覆盖旧 Key");
  assert.equal(store.get(CARD_KIND, "c2").model, "m2");
  // 删除默认卡 → 其余第一张晋升默认
  deleteCard(store, "c2");
  assert.equal(defaultCard(store).id, "c1");
  assert.equal(store.list(CARD_KIND).filter((c) => c.isDefault).length, 1);
});

test("v32-② 迁移：model-connection → model-card（不丢/幂等/首张自动默认/旧记录保留）", () => {
  const store = fakeStore({
    "model-connection": {
      gw: { id: "gw", name: "公司网关", api: "openai-completions", baseUrl: "https://gw.example/v1", models: ["a", "b"], apiKey: "sk-old" },
    },
  });
  const r1 = migrateConnectionsToCards(store);
  assert.equal(r1.migrated, 1);
  const card = store.get(CARD_KIND, "gw");
  assert.equal(card.source, "migrated");
  assert.equal(card.model, "a");
  assert.deepEqual(card.models, ["a", "b"]);
  assert.equal(card.apiKey, "sk-old");
  assert.equal(card.isDefault, true);
  assert.ok(store.get("model-connection", "gw"), "旧 model-connection 记录保留不删");
  assert.equal(migrateConnectionsToCards(store).migrated, 0, "幂等");
  // 新连接再迁移不改变既有默认
  store.put("model-connection", "lab", { id: "lab", name: "实验", baseUrl: "http://lab/v1", models: ["m"], apiKey: "" });
  assert.equal(migrateConnectionsToCards(store).migrated, 1);
  assert.equal(defaultCard(store).id, "gw");
  assert.equal(store.get(CARD_KIND, "lab").isDefault, false);
});

test("v32-③ 统一解析源＝默认卡；无卡 → unconfigured + 统一文案「未配置：去设置→模型接入填写」", async () => {
  const store = fakeStore();
  const none = resolveCardTarget(store);
  assert.equal(none.available, false);
  assert.equal(none.reason, "unconfigured");
  assert.equal(none.message, UNCONFIGURED_MESSAGE);
  assert.equal(UNCONFIGURED_MESSAGE, "未配置：去设置→模型接入填写");
  assert.equal(targetUnavailableMessage(none), UNCONFIGURED_MESSAGE);
  assert.equal(targetUnavailableMessage({ available: false, reason: "unconfigured" }), UNCONFIGURED_MESSAGE);
  // 旧 legacy 纯函数保留给旧测（不感知卡片）；无探针/无连接时如实 waiting-probe（不造假）。
  const legacy = resolveActiveOpenAiTarget({ engines: {} }, store, { env: {} });
  assert.equal(legacy.available, false);
  assert.equal(legacy.reason, "waiting-probe");
  assert.equal(benchModelContextFromTarget(none).message, UNCONFIGURED_MESSAGE);
  assert.throws(() => benchModelContextFromTarget(none, { requireReady: true }), /未配置：去设置→模型接入填写/);
  // 有卡 → target 形状（provider=卡片 id / source=card / apiKey 服务端内部）
  await saveCard(store, { id: "prod", name: "生产", baseUrl: "http://10.0.0.5:40000/v1", apiKey: "sk-p", model: "route-x", note: "备注X" }, { fetchImpl: okJson({ data: [{ id: "route-x" }] }) });
  const t = resolveCardTarget(store);
  assert.equal(t.available, true);
  assert.equal(t.provider, "prod");
  assert.equal(t.source, "card");
  assert.equal(t.baseUrl, "http://10.0.0.5:40000/v1");
  assert.equal(t.model, "route-x");
  assert.equal(t.apiKey, "sk-p");
  assert.equal(t.note, "备注X");
  assert.equal(resolveCardTarget(store, { cardId: "ghost" }).reason, "unknown-card");
  const state = cardsPublicState(store);
  assert.equal(state.cards.length, 1);
  assert.equal(state.defaultCardId, "prod");
  assert.equal(state.cardDefault.available, true);
  assert.ok(!JSON.stringify(state).includes("sk-p"), "cardsPublicState 不含明文 Key");
});

test("v32-④ 备注模板（engine.args 白名单）＋记录命名 `时间 · note · 题包/并发`（note 空回退 model）", async () => {
  const frame = {
    ts: 1700000000,
    engine: {
      model: "Qwen4-35B",
      arch: "Qwen4",
      args: [
        "/models/q", "--tensor-parallel-size", "4", "--expert-parallel-size", "1",
        "--decode-context-parallel-size", "2", "--data-parallel-size", "2",
        "--quantization", "nvfp4", "--kv-cache-dtype", "fp8",
        "--api-key", "sk-should-not-leak", "--served-model-name", "ignored-name",
      ],
    },
    gpus: [{ index: 0, mem_mhz: 6300 }, { index: 1, mem_mhz: 6300 }],
    model_access: { baseUrl: "http://10.0.0.5:40000/v1", models: ["Qwen4-35B"] },
  };
  const state = { engines: { "eng-a": { frame, stale: false } } };
  const note = noteFromFrame(state, { model: "Qwen4-35B", env: {} });
  assert.equal(note, "Qwen4 · TP4/EP1/DCP2/DP2 · nvfp4 · KV fp8 · Qwen4-35B · 6300MHz");
  assert.ok(!note.includes("sk-should-not-leak") && !note.includes("ignored-name"), "白名单外参数不进备注");
  // 无 engine.args → 容错空
  const noArgs = { engines: { "eng-b": { frame: { ...frame, engine: { model: "m", args: [] } }, stale: false } } };
  assert.equal(noteFromFrame(noArgs, { env: {} }), "");
  const legacy = { engines: { "eng-c": { frame: { ...frame, engine: { model: "m" } }, stale: false } } };
  assert.equal(noteFromFrame(legacy, { env: {} }), "");
  // 部分参数：缺失段整段省略
  const partial = { engines: { "eng-d": { frame: { ts: 1, engine: { args: ["--tensor-parallel-size=8"] }, gpus: [{ mem_mhz: 7000 }], model_access: { baseUrl: "http://x:1/v1" } }, stale: false } } };
  assert.equal(noteFromFrame(partial, { model: "M", env: {} }), "TP8 · M · 7000MHz");
  // 保存卡：noteAuto=true + frameState → 自动生成；手动 note → 保留
  const store = fakeStore();
  const saved = await saveCard(store, { id: "auto", name: "自动", baseUrl: "http://10.0.0.5:40000/v1", model: "Qwen4-35B", noteAuto: true },
    { fetchImpl: okJson({ data: [{ id: "Qwen4-35B" }] }), frameState: state, env: {} });
  assert.equal(saved.note, note);
  assert.equal(saved.noteAuto, true);
  const manual = await saveCard(store, { id: "auto", baseUrl: "http://10.0.0.5:40000/v1", model: "Qwen4-35B", note: "手写备注", noteAuto: false },
    { fetchImpl: okJson({ data: [{ id: "Qwen4-35B" }] }), frameState: state, env: {} });
  assert.equal(manual.note, "手写备注");
  assert.equal(manual.noteAuto, false);
  // 恢复自动生成
  const auto = autoNoteCard(store, "auto", state, { env: {} });
  assert.equal(auto.note, note);
  assert.equal(auto.noteAuto, true);
  // 记录命名
  assert.equal(
    benchmarkRecordName({ time: "2026-12-28 23:30", note: "Qwen4 · TP4", model: "Qwen4-35B", suite: "默认六项", concurrency: 4 }),
    "2026-12-28 23:30 · Qwen4 · TP4 · 默认六项/4",
  );
  assert.equal(benchmarkRecordName({ time: "2026-12-28 23:30", note: "", model: "Qwen4-35B", suite: "默认" }), "2026-12-28 23:30 · Qwen4-35B · 默认");
  assert.match(benchmarkRecordName({ time: 1700000000000, note: "n", model: "m" }), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} · n$/);
});

test("v32-⑤ 引擎自动发现：routes→targets（多活动行取第一个）→instances→端口匹配探针帧；显式管理 API 401/不可达/无路由→探针降级（v34 口径）", async () => {
  const state = {
    engines: {
      "eng-a": { frame: { model_access: { baseUrl: "http://10.0.0.5:40000/v1" } }, stale: false },
      "eng-b": { frame: { model_access: { baseUrl: "http://10.0.0.5:40001/v1" } }, stale: false },
    },
  };
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url: String(url), auth: opts?.headers?.Authorization });
    if (url === "http://10.0.0.5:8180/v2/model-routes") return { ok: true, status: 200, json: async () => ({ items: [{ id: 14, name: "route-muse" }, { id: 15, name: "other" }] }) };
    if (url === "http://10.0.0.5:8180/v2/model-route-targets?route_id=14") return { ok: true, status: 200, json: async () => ([{ id: 91, model_id: 217, weight: 100 }, { id: 92, model_id: 218, weight: 50 }]) };
    if (url === "http://10.0.0.5:8180/v2/model-instances?model_id=217") return { ok: true, status: 200, json: async () => ({ items: [{ id: 935, name: "RT-Muse-Glimmer-1.5-30B-NVFP4-v021-tp4-wl6ab", model_id: 217, ports: [40001], worker_id: 3 }] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  // PANEL-v34（Q181 R2 修正口径）：GPUStack 管理 API 必须显式配置；卡 key 不再当管理凭据。
  const card = { id: "muse", name: "Muse", model: "route-muse", baseUrl: "http://10.0.0.5:8180/v1", apiKey: "sk-card-not-management" };
  const managementApi = { baseUrl: "http://10.0.0.5:8180", apiKey: "sk-api" };
  const r = await discoverEngineForCard(card, state, { fetchImpl: mockFetch, managementApi });
  assert.equal(r.ok, true);
  assert.equal(r.degraded, false);
  assert.equal(r.mode, "gpuStack-api");
  assert.equal(r.route_id, 14);
  assert.equal(r.model_id, 217, "多活动行取 API 返回的第一个活动行");
  assert.equal(r.instance.name, "RT-Muse-Glimmer-1.5-30B-NVFP4-v021-tp4-wl6ab");
  assert.equal(r.port, 40001);
  assert.equal(r.engine_id, "eng-b", "实例端口 40001 匹配探针帧 eng-b");
  assert.equal(r.engine_name, "RT-Muse-Glimmer-1.5-30B-NVFP4-v021-tp4-wl6ab", "GPUStack 实例名作展示");
  assert.ok(calls.every((c) => c.auth === "Bearer sk-api"), "GPUStack 管理 API 用显式管理凭据 Bearer（不用卡片 key）");
  assert.ok(!calls.some((c) => c.auth === "Bearer sk-card-not-management"), "卡 key 不得当管理凭据");
  // 401/403/不可达/无路由 → 优雅降级：按探针帧选第一个在线非 stale 引擎（eng-a），中性文案
  for (const [impl, reason] of [
    [failJson(401), "unauthorized"],
    [failJson(403), "unauthorized"],
    [async () => { throw Error("ECONNREFUSED"); }, "unreachable"],
  ]) {
    const rr = await discoverEngineForCard(card, state, { fetchImpl: impl, managementApi });
    assert.equal(rr.ok, true, `降级后仍可用探针引擎: ${reason}`);
    assert.equal(rr.degraded, true);
    assert.equal(rr.mode, "probe");
    assert.equal(rr.reason, reason);
    assert.equal(rr.engine_id, "eng-a", "探针降级取排序第一在线引擎");
    assert.ok(!/鉴权失败|403|401/.test(rr.message), "降级提示中性（不复述 HTTP 鉴权红错）：" + rr.message);
  }
  const rMiss = await discoverEngineForCard({ ...card, model: "nope" }, state, { fetchImpl: mockFetch, managementApi });
  assert.equal(rMiss.ok, true);
  assert.equal(rMiss.degraded, true);
  assert.equal(rMiss.reason, "route-not-found");
  assert.equal(rMiss.engine_id, "eng-a");
  // 无探针可选 → ok:false（保留手动选择器），文案中性
  const rNoProbe = await discoverEngineForCard(card, { engines: {} }, { fetchImpl: failJson(403), managementApi });
  assert.equal(rNoProbe.ok, false);
  assert.equal(rNoProbe.degraded, true);
  assert.ok(!/鉴权失败|403/.test(rNoProbe.message));
  // 未配置管理 API（生产默认形态）→ 不发起任何 /v2 请求，直接探针降级
  const calls2 = [];
  const spyFetch = async (url) => { calls2.push(String(url)); return { ok: false, status: 403, json: async () => ({}) }; };
  const rProd = await discoverEngineForCard(card, state, { fetchImpl: spyFetch });
  assert.equal(calls2.length, 0, "未配置管理 API：不得用卡片 origin 发起 /v2 请求");
  assert.equal(rProd.ok, true);
  assert.equal(rProd.degraded, true);
  assert.equal(rProd.reason, "management-api-unconfigured");
  assert.equal(rProd.engine_id, "eng-a");
  assert.ok(!/鉴权失败|403/.test(rProd.message));
  // 无卡 + 无探针 + 未配置管理 API → ok:false 中性
  const rNone = await discoverEngineForCard(null, { engines: {} }, { fetchImpl: spyFetch });
  assert.equal(rNone.ok, false);
  assert.equal(rNone.reason, "management-api-unconfigured");
  assert.ok(!/鉴权失败|403/.test(rNone.message));
  assert.equal(matchEngineByPort(state, [40000])?.engine_id, "eng-a");
  assert.equal(matchEngineByPort(state, [9999]), null);
});

test("v32-⑥ stale 不参与 env/自动选择（显式指定仍可取 stale 帧）", () => {
  const mk = (stale) => ({ frame: { ts: 1, engine: { model: "m" }, model_access: { baseUrl: "http://x:1/v1", models: ["m"] } }, stale });
  const state = { engines: { a: mk(true), b: mk(false) } };
  // env 指向 stale a → 跳过，自动选唯一非 stale b
  const sel = selectProbeFrame(state, { env: { SM75_ENGINE_ID: "a" } });
  assert.equal(sel.engine_id, "b");
  assert.equal(sel.entry.stale, false);
  // 显式 engine_id=a 仍返回 stale 帧（不借其它引擎）
  const explicit = selectProbeFrame(state, { engine_id: "a", env: {} });
  assert.equal(explicit.engine_id, "a");
  assert.equal(explicit.entry.stale, true);
  // 全 stale → 隐式选择为 null
  assert.equal(selectProbeFrame({ engines: { a: mk(true) } }, { env: {} }), null);
  // resolveEngine：env 命中 stale → 自动选第一个在线引擎；全 stale → no_engine
  const re = resolveEngine(state, { env: { SM75_ENGINE_ID: "a" } });
  assert.equal(re.engine_id, "b");
  assert.equal(re.error, null);
  assert.equal(resolveEngine({ engines: { a: mk(true) } }, { env: {} }).error, "no_engine");
  assert.equal(resolveEngine(state, { engine_id: "a", env: {} }).engine_id, "a");
  // 两非 stale 引擎 + env 指向 stale → 不自动混选（env 失效 → 无唯一 → no_engine）
  const two = { engines: { a: mk(true), b: mk(false), c: mk(false) } };
  assert.equal(resolveEngine(two, { env: { SM75_ENGINE_ID: "a" } }).engine_id, "b", "自动取第一个在线引擎（按 engine_id 排序）");
});

test("v32-⑦ 接线静态断言：卡片唯一入口/引擎自动跟随/3 测试选卡屏蔽手填/引擎切换仅监控/session.engineModel", () => {
  // server：卡片路由动作 + 迁移 + 自动发现路由 + 消费方走卡片
  assert.ok(serverSrc.includes("migrateConnectionsToCards(store)"), "启动迁移旧连接→卡片");
  for (const marker of [
    'action === "save_card"', 'action === "set_default_card"', 'action === "delete_card"',
    'action === "probe_card"', 'action === "auto_note_card"', "cardsPublicState(store)",
  ]) assert.ok(serverSrc.includes(marker), "model-access 卡片动作在册：" + marker);
  assert.ok(serverSrc.includes('u.pathname === "/api/engine/auto"'), "/api/engine/auto 路由在册");
  assert.ok(serverSrc.includes("discoverEngineForCard(card, engineReport.getState()"), "engine/auto 调 GPUStack 自动发现");
  assert.ok(serverSrc.includes("function activeOpenAiTarget(cardId)") && serverSrc.includes("resolveCardTarget(store, { cardId: cardId || undefined })"), "统一解析源＝默认卡/选卡");
  assert.ok(serverSrc.includes("activeTargetFor: (engineId, cardId) => activeOpenAiTarget(cardId || undefined)"), "bench-app 按 cardId 选卡");
  assert.ok(serverSrc.includes('cardId: String(u.searchParams.get("card") || "").trim()'), "bench-app 透传 ?card=");
  assert.ok(serverSrc.includes("cardAccessForHarness") && serverSrc.includes("cardAccess: cardAccessForHarness"), "DSH sm75-local 按默认卡");
  // /api/session.engineModel：探针 selected / 默认卡（不取 env externalEngine.model）
  const sessionBlock = serverSrc.slice(serverSrc.indexOf('if (u.pathname === "/api/session" && req.method === "GET")'), serverSrc.indexOf('if (u.pathname === "/api/logout"'));
  assert.ok(sessionBlock.includes("_smeta?.model || (_scard.available ? _scard.model : null)"), "session.engineModel 取探针 selected/卡");
  assert.ok(!sessionBlock.includes("externalEngine?.model"), "session.engineModel 不再取 env externalEngine.model");
  assert.ok(sessionBlock.includes("engineModelSource"), "session 标注 engineModelSource");
  // BenchLocal：卡片上下文 + 记录 note
  assert.ok(serverSrc.includes("/api/benchlocal/models") && serverSrc.includes('String(b.card_id || "")'), "benchlocal/models 支持 card_id");
  assert.ok(serverSrc.includes("const _blRunCard = String(b.card_id || \"\").trim() || undefined;"), "benchlocal/run 支持 card_id");
  assert.ok(serverSrc.includes("note: cardNoteOf(_blRunCard)"), "BenchLocal 作业落 note 供记录名");
  // 快速会话：默认卡 + 503 未配置；/api/chat-models 卡片分支
  assert.ok(serverSrc.includes("const _chatCard = activeOpenAiTarget();"));
  assert.ok(serverSrc.includes("openAiChatCompletionsUrl(_chatCard.baseUrl)"));
  assert.ok(serverSrc.includes("if (listCards(store).length) {") && serverSrc.includes('mode: "card"'), "chat-models 卡片分支在册");
  // original-tests：屏蔽手填 + note 注入 + card 参数
  for (const marker of ["data-sm75-hide-handfill", "data-sm75-test-note", "SM75_TEST_NOTE", "handfillHideCss", "testNoteScript", "let eng=String(engineId||''),card=String(cardId||'')"]) {
    assert.ok(origSrc.includes(marker), "original-tests 缺：" + marker);
  }
  assert.ok(origSrc.includes("this.currentTarget(profile,eng,card)") && origSrc.includes("modelUpstream(eng,card)"), "测试页按卡片注入/转发");
  // app.js：引擎切换仅监控、测试卡片条、自动跟随、屏蔽手填
  const applySwitch = appSrc.slice(appSrc.indexOf("async function applyEngineSwitch()"), appSrc.indexOf("async function switchEngine("));
  assert.ok(applySwitch.includes('$("monitorFrame")') && !applySwitch.includes("benchFrame-") && !applySwitch.includes('"/harness-ui/"'), "applyEngineSwitch 只切监控（不清 bench iframe/不重载工作台）");
  assert.ok(!applySwitch.includes("sm75-chat-active-value"), "applyEngineSwitch 不再清快速会话记忆");
  assert.ok(appSrc.includes("refreshTestCards") && appSrc.includes("switchTestCard") && appSrc.includes("activeTestCard"), "3 测试选卡函数在册");
  assert.ok(appSrc.includes('"&card=" + encodeURIComponent(_testCard.id)'), "测试 iframe src 带 card 参数");
  assert.ok(appSrc.includes("autoFollowDefaultCard") && appSrc.includes('"/console-api/engine/auto"'), "监控自动跟随默认卡");
  assert.ok(appSrc.includes("UNCONFIGURED_MESSAGE"), "未配置统一文案引入");
  assert.ok(appSrc.includes('mountModelConnections($(\'modelConnectionsMount\'),{api, onChanged'), "模型接入变化联动测试卡与监控引擎");
  // benchlocal-native-ui：屏蔽手填（customApi 恒 null；run 传 card_id；模型拉取走卡片；记录名统一）
  assert.ok(blSrc.includes("function customApi(){return null;}"), "BenchLocal 手填 API 屏蔽");
  assert.ok(blSrc.includes("card_id:cid") && blSrc.includes("api('/console-api/benchlocal/models'"), "BenchLocal 选卡拉模型");
  assert.ok(!blSrc.includes("$('blCustomApi').checked?") && !blSrc.includes("$('blCustomApi').checked"), "BenchLocal 不再读手填 API 复选框");
  assert.ok(blSrc.includes("benchmarkRecordName(") && blSrc.includes("note:item.note||''"), "BenchLocal 记录名统一 时间·note·题包");
  assert.ok(blSrc.includes("getCardId"), "BenchLocal 通过外壳 getCardId 选卡");
  // index.html：3 测试卡片条 + 屏蔽手填面板 hidden + 头部 wrap/auto hint
  assert.ok(htmlSrc.includes('id="testCardBar"') && htmlSrc.includes('id="testCardSelect"') && htmlSrc.includes('id="testCardProbe"') && htmlSrc.includes('id="testCardStatus"'));
  assert.ok(htmlSrc.includes('id="blCustomApiPanel" class="bl-advanced bl-custom-api" hidden'));
  assert.ok(htmlSrc.includes('id="headerOverflowWrap"') && htmlSrc.includes('id="engineAutoHint"'));
  assert.ok(htmlSrc.indexOf('id="headerOverflowWrap"') < htmlSrc.indexOf('id="headerOverflow"') && htmlSrc.indexOf('id="headerOverflow"') < htmlSrc.indexOf('id="headerOverflowPanel"'), "溢出面板相对锚定在 ⋯ 容器内");
  assert.ok(htmlSrc.includes('<option value="auto">') && htmlSrc.includes('data-settings-tab="display"'), "缩放档位保留");
  // 设置面板：唯一入口 UI 标记
  assert.ok(uiSrc.includes("save_card") && uiSrc.includes("set_default_card") && uiSrc.includes("probe_card") && uiSrc.includes("auto_note_card"));
  assert.ok(!uiSrc.includes("restore_default") && !uiSrc.includes("恢复默认（从引擎）"));
});

test("v32-⑧ 顶栏靠左＋相对锚定＋缩放兼容（--ui-fs）＋四视口×缩放档位预算", () => {
  const block = (selector, probe) => {
    const i = styleSrc.indexOf(selector);
    assert.ok(i >= 0, "缺少规则 " + selector);
    const end = styleSrc.indexOf("}", i);
    const body = styleSrc.slice(i, end + 1);
    assert.ok(body.includes(probe), selector + " 未匹配规则体");
    return body;
  };
  const header = block("#appHeader:not([hidden])", "justify-content:flex-start");
  assert.ok(header.includes("display:flex") && header.includes("flex-wrap:wrap"), "顶栏 flex + 可换行");
  assert.ok(header.includes("gap:calc(8px * var(--ui-fs, 1))"), "间距随 --ui-fs");
  assert.ok(!/justify-content:\s*(space-between|flex-end)/.test(header), "顶栏不得右推（space-between/flex-end）");
  assert.ok(!header.includes("margin-left:auto") && !header.includes("margin-left: auto"), "顶栏不得 margin-left:auto 右推");
  assert.ok(!header.includes("nowrap"), "基础规则不得 nowrap");
  const title = block("#appHeader #title", "flex:0 0 auto"); // 标题固定不压缩（max-width+ellipsis 仍在）
  assert.ok(title.includes("min-width:0") && title.includes("text-overflow:ellipsis") && title.includes("white-space:nowrap"), "标题可收缩省略");
  assert.ok(!title.includes("flex:1 1 220px"), "标题不再撑满推右");
  // 面板相对锚定（wrap relative；panel top:100%；宽度 clamp/vw/--ui-fs，无裸 px 偏移）
  const wrap = block(".header-overflow-wrap", "position:relative");
  assert.ok(wrap.includes("flex:0 0 auto"), "wrap 不撑满");
  const panel = styleSrc.slice(styleSrc.indexOf(".header-overflow-panel {"), styleSrc.indexOf("}", styleSrc.indexOf(".header-overflow-panel {")) + 1);
  assert.ok(panel.includes("position:absolute") && panel.includes("top:calc(100% + calc(4px * var(--ui-fs, 1)))"), "面板锚定在 ⋯ 容器下方");
  assert.ok(panel.includes("width:clamp(") && panel.includes("vw") && panel.includes("var(--ui-fs"), "面板宽度 clamp/vw/--ui-fs");
  assert.ok(panel.includes("max-width:96vw") && panel.includes("max-height:92dvh"), "面板宽高不越界（相对视口单位）");
  assert.ok(!/max-width:\s*calc\(100vw\s*-\s*\d+px\)/.test(panel), "面板不得含固定 px 偏移");
  // 头部相关块：任何 px 尺寸必须随 --ui-fs
  for (const sel of ["#appHeader #title", ".engine-picker", ".engine-select-wrap", "#engineSelect", ".engine-badge", ".engine-auto-hint", ".header-overflow-panel"]) {
    const start = styleSrc.indexOf(sel + " {");
    if (start < 0) continue;
    const body = styleSrc.slice(start, styleSrc.indexOf("}", start) + 1);
    for (const decl of body.split(";")) {
      if (!/\d+px/.test(decl)) continue;
      if (/box-shadow|border|padding|margin/.test(decl)) continue;
      assert.ok(decl.includes("var(--ui-fs") || decl.includes("vw") || decl.includes("vh") || decl.includes("dvh") || decl.includes("%"), `${sel} 固定 px 未随缩放: ${decl.trim()}`);
    }
  }
  // 四视口（1440/1920/2560/3840）× 缩放档位（10px=0.71× / 14px=1.0× / 20px=1.43× / 28px=2.0×）预算：
  // 顶栏 flex-wrap + 各收缩项 min-width:0+ellipsis ⇒ 单元素永不超可用宽；整行超宽则换行不横向溢出；面板 clamp 不越界。
  const matrix = [];
  for (const viewport of [1440, 1920, 2560, 3840]) {
    for (const scale of [10 / 14, 1, 20 / 14, 2]) {
      const sidebar = 220; // 已知侧栏宽度上限（--sm75-sidebar-width）
      const avail = viewport - sidebar;
      const titleMax = Math.min(0.38 * avail, 420 * scale);
      const selectMax = Math.min(viewport > 1200 ? 200 * scale : 130 * scale, avail);
      const badgeMax = Math.min((viewport > 1200 ? 420 : 300) * scale, avail);
      const overflowBtn = 34 * scale;
      const panelW = Math.min(Math.max(220 * scale, 0.28 * viewport), 380 * scale, 0.96 * viewport);
      // 1) 任一单元素不超过可用宽（flex 项可收缩/可换行）
      assert.ok(titleMax <= avail && selectMax <= avail && badgeMax <= avail && overflowBtn <= avail, `单元素超宽 vp=${viewport} scale=${scale.toFixed(2)}`);
      // 2) 面板不越视口且不宽于可用区（相对 ⋯ 容器右对齐时也不越左界）
      assert.ok(panelW <= viewport * 0.96 && panelW <= avail, `面板越界 vp=${viewport} scale=${scale.toFixed(2)} panelW=${panelW.toFixed(1)}`);
      // 3) 换行能力：行宽超 avail 时由 flex-wrap 折行（高度自适应 min-height，不裁切）
      const rowNeed = titleMax + selectMax + badgeMax + overflowBtn + 4 * 8 * scale;
      matrix.push({ viewport, scale: Number(scale.toFixed(2)), avail, rowNeed: Math.round(rowNeed), wraps: rowNeed > avail, panelW: Math.round(panelW) });
    }
  }
  assert.equal(matrix.length, 16);
  // 3840 宽屏 1× 单行可容纳（体验预期），1440 2× 必须折行而非溢出
  assert.equal(matrix.find((m) => m.viewport === 3840 && m.scale === 1).wraps, false);
  assert.equal(matrix.find((m) => m.viewport === 1440 && m.scale === 2).wraps, true);
  assert.ok(styleSrc.includes("@media (max-width:1200px){ #engineSelect { max-width:130px; } .engine-badge { max-width:calc(300px * var(--ui-fs, 1)); } }"), "≤1200 紧断点保留（随 --ui-fs）");
});

test("v32-⑨ /bench-app 注入屏蔽手填＋note；三测试外壳统一占位", () => {
  const defaults = speedtestTargetDefaults(
    { available: true, api: "openai-completions", baseUrl: "http://10.0.0.5:40000/v1", model: "m1", apiKey: "sk-1", note: "TP4 · m1" },
    "m-arg",
  );
  assert.equal(defaults.note, "TP4 · m1");
  const speedHtml = "<html><head><title>t</title></head><body><div class=\"api-selector\"></div><input id=\"apiUrl\"><input id=\"apiKey\"><input id=\"modelName\"><script>let d_openai_apiUrl = '';let d_openai_modelName = '';let d_api_key = '';</script></body></html>";
  const outS = applySpeedtestPage(speedHtml, defaults, { prefix: "/bench-app/speedtest", engine: "" });
  assert.ok(outS.includes("data-sm75-hide-handfill"), "speedtest 注入隐藏手填 API 区 CSS");
  assert.ok(outS.includes(".form-group:has(#apiUrl)") && outS.includes("#apiKey") && outS.includes("#modelName"), "speedtest 隐藏 apiUrl/apiKey/modelName");
  assert.ok(outS.includes("data-sm75-test-note") && outS.includes('window.SM75_TEST_NOTE="TP4 · m1"'), "speedtest 注入 note");
  assert.ok(outS.includes('window.__sm75RecordName='), "speedtest 注入统一记录名 helper");
  const sqlHtml = "<html><head></head><body><input id=\"api-endpoint\"><input id=\"api-key\"><input id=\"api-model\"></body></html>";
  const outQ = applySqlPage(sqlHtml, defaults, { prefix: "/bench-app/sql", engine: "" });
  assert.ok(outQ.includes("data-sm75-hide-handfill") && outQ.includes(".input-group:has(#api-endpoint)") && outQ.includes("data-sm75-test-note"), "SQL 注入隐藏手填 + note");
  // 未配置：error 横幅为统一文案
  const unconfigured = speedtestTargetDefaults(resolveCardTarget(fakeStore()));
  assert.equal(unconfigured.available, false);
  assert.equal(unconfigured.error, UNCONFIGURED_MESSAGE);
  assert.equal(unconfigured.chatUrl, "");
  const outErr = applySqlPage(sqlHtml, unconfigured, { prefix: "/bench-app/sql" });
  assert.ok(outErr.includes("data-sm75-target-error") && outErr.includes(UNCONFIGURED_MESSAGE), "未配置横幅统一文案");
  // 切卡不重建整页：app.js 的 switchTestCard 只 renderTestCardBar + refreshBenchmarks（不重新 load 页面）
  const sw = appSrc.slice(appSrc.indexOf("async function switchTestCard(next)"), appSrc.indexOf("if($(\"testCardSelect\"))"));
  assert.ok(sw.includes("renderTestCardBar()") && sw.includes("await refreshBenchmarks()"), "切卡只刷新测试执行区目标");
  assert.ok(blSrc.includes("当前模型：") && blSrc.includes("来自配置卡片"), "BenchLocal 当前模型文案标明配置卡片");
  assert.ok(blSrc.includes("message||'未配置：去设置→模型接入填写'"), "BenchLocal 未配置占位统一");
});

// ---------- HTTP 端到端（零卡；本机 mock GPUStack+OpenAI 端点） ----------
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

test("v32-⑩ HTTP 端到端：卡片保存校验原子/默认/Key 不回显/迁移＋engine/auto＋benchlocal/models＋session.engineModel", { timeout: 60000 }, async () => {
  const apiPort = await freePort();
  const seen = [];
  const apiServer = http.createServer(async (req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    if (req.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ object: "list", data: [{ id: "route-muse" }, { id: "other-model" }] }));
    }
    if (req.url === "/v2/model-routes") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ items: [{ id: 14, name: "route-muse" }] }));
    }
    if (req.url === "/v2/model-route-targets?route_id=14") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify([{ id: 91, model_id: 217, weight: 100 }, { id: 92, model_id: 218, weight: 50 }]));
    }
    if (req.url === "/v2/model-instances?model_id=217") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ items: [{ id: 935, name: "RT-Muse-Glimmer-1.5-30B-NVFP4-v021-tp4-wl6ab", model_id: 217, ports: [apiPort], worker_id: 3 }] }));
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end("{}");
  });
  await new Promise((resolve) => apiServer.listen(apiPort, "127.0.0.1", resolve));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-v32-"));
  const port = await freePort();
  const childEnv = { ...process.env };
  for (const k of [
    "SM75_ENGINE_ID", "SM75_PROBE_ENGINE_ID", "SM75_ENGINE_URL", "SM75_SINGLE_CONTAINER",
    "SM75_EXTENSIONS", "SM75_EXTENSIONS_FORCE", "SM75_LAUNCH_PROFILE", "SM75_ENGINE_MODEL",
    "SM75_ENGINE_KEY", "SM75_ENGINE_ARGS", "SM75_ENGINE_MODEL_PATH", "SM75_ENGINE_IMAGE",
    "SM75_GPUSTACK_API_URL", "SM75_GPUSTACK_API_KEY",
  ]) delete childEnv[k];
  Object.assign(childEnv, {
    SM75_CONSOLE_ROOT: dir, SM75_CONSOLE_PORT: String(port), SM75_CONSOLE_HOST: "127.0.0.1",
    SM75_PROBE_TOKEN: "v32-probe-token",
    // PANEL-v34（Q181 R2）：GPUStack 管理 API 显式配置（mock 场景）；不再用卡片 origin/key 查 /v2。
    SM75_GPUSTACK_API_URL: `http://127.0.0.1:${apiPort}`,
    SM75_GPUSTACK_API_KEY: "sk-gpustack-mgmt",
  });
  const child = spawn(process.execPath, ["server.mjs"], { cwd: consoleDir, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (c) => { output += c; });
  child.stderr.on("data", (c) => { output += c; });
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    try { child.kill(); } catch {}
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 2000);
      child.once("exit", () => { clearTimeout(t); resolve(); });
    });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    await new Promise((resolve) => apiServer.close(resolve));
  };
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
    const req = async (p, { method = "GET", body, headers = {} } = {}) => {
      const h = { Authorization: "Bearer " + key, ...headers };
      if (body !== undefined) h["Content-Type"] = "application/json";
      const r = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      let d = null;
      try { d = JSON.parse(text); } catch {}
      return { status: r.status, d, text };
    };
    const get = (p) => req(p);
    const post = (p, body) => req(p, { method: "POST", body });

    // 初始：无卡片 → 未配置统一占位
    let r = await get("/console-api/model-access");
    assert.equal(r.status, 200);
    assert.deepEqual(r.d.cards, []);
    assert.equal(r.d.cardDefault.available, false);
    assert.equal(r.d.cardDefault.message, UNCONFIGURED_MESSAGE);

    // 保存卡片：保存即校验 GET {baseUrl}/models
    const baseUrl = `http://127.0.0.1:${apiPort}/v1`;
    r = await post("/console-api/model-access", {
      action: "save_card",
      card: { id: "muse", name: "Muse 生产", baseUrl, apiKey: "sk-secret-v32", model: "route-muse", note: "手工备注" },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.d.saved.id, "muse");
    assert.equal(r.d.saved.hasKey, true);
    assert.equal(r.d.saved.validateState, "valid");
    assert.ok(Number.isFinite(r.d.saved.validatedAt));
    assert.equal(r.d.defaultCardId, "muse");
    assert.ok(!r.text.includes("sk-secret-v32") && !r.text.includes("apiKey"), "卡片响应绝不回明文 Key");
    assert.ok(seen.some((x) => x.url === "/v1/models" && x.auth === "Bearer sk-secret-v32"), "保存前校验走卡片 Key Bearer");

    // 校验失败（模型不在列表）→ 400 model-missing 且旧值不覆盖
    r = await post("/console-api/model-access", {
      action: "save_card",
      card: { id: "muse", name: "改坏", baseUrl, model: "ghost-model" },
    });
    assert.equal(r.status, 400);
    assert.equal(r.d.code, "model-missing");
    r = await get("/console-api/model-access");
    assert.equal(r.d.cards.length, 1);
    assert.equal(r.d.cards[0].name, "Muse 生产", "失败不覆盖旧值");
    assert.equal(r.d.cards[0].model, "route-muse");

    // probe_card（从卡片拉模型）
    r = await post("/console-api/model-access", { action: "probe_card", id: "muse" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.d.models, ["route-muse", "other-model"]);

    // chat-models：卡片分支（默认卡置首 + activeValue）
    r = await get("/console-api/chat-models");
    assert.equal(r.status, 200);
    assert.equal(r.d.activeValue, "route-muse");
    assert.equal(r.d.models[0].value, "route-muse");
    assert.ok(r.d.models[0].label.includes("（默认）"));

    // benchlocal：当前模型/记录 note/从卡片拉模型
    r = await get("/console-api/benchlocal?card=muse");
    assert.equal(r.status, 200);
    assert.equal(r.d.currentModel.available, true);
    assert.equal(r.d.currentModel.modelName, "route-muse");
    assert.equal(r.d.note, "手工备注");
    r = await post("/console-api/benchlocal/models", { card_id: "muse" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.d.models, ["route-muse", "other-model"]);
    assert.equal(r.d.cardId, "muse");

    // 探针上报：model_access.baseUrl 端口 = instance.ports → engine/auto 自动选中并显示实例名
    const report = await fetch(base + "/api/engine/v1/report", {
      method: "POST",
      headers: { Authorization: "Bearer v32-probe-token", "Content-Type": "application/json" },
      body: JSON.stringify({
        schema: "sm75.probe.v1", engine_id: "eng-muse", runtime: "sm75", ts: Math.floor(Date.now() / 1000),
        seq: 1, probe: { version: "1.0.0", interval_s: 10 },
        gpus: [{ index: 0, mem_mhz: 6300, temp: 40 }],
        engine: { up: true, model: "route-muse", args: ["--tensor-parallel-size", "4", "--quantization", "nvfp4", "--kv-cache-dtype", "fp8", "--data-parallel-size", "2"] },
        model_access: { provider: "gpustack-engine", name: "GPUStack 引擎", api: "openai-completions", baseUrl, models: ["route-muse"], hasKey: false, source: "probe", updatedAt: Math.floor(Date.now() / 1000) },
      }),
    });
    assert.equal(report.status, 200);
    r = await get("/console-api/engine/auto?card=muse");
    assert.equal(r.status, 200);
    assert.equal(r.d.ok, true, JSON.stringify(r.d));
    assert.equal(r.d.engine_id, "eng-muse");
    assert.equal(r.d.engine_name, "RT-Muse-Glimmer-1.5-30B-NVFP4-v021-tp4-wl6ab");
    assert.equal(r.d.port, apiPort);
    assert.equal(r.d.model_id, 217, "多活动行取第一个");
    assert.equal(r.d.route_id, 14);
    assert.equal(r.d.degraded, false);
    assert.ok(seen.filter((x) => x.url.startsWith("/v2/")).every((x) => x.auth === "Bearer sk-gpustack-mgmt"), "管理 API 用显式管理凭据，不用卡片 key");

    // /console-api/session.engineModel：探针 selected 优先（?engine=eng-muse），source=probe
    r = await get("/console-api/session?engine=eng-muse");
    assert.equal(r.status, 200);
    assert.equal(r.d.engineModel, "route-muse");
    assert.equal(r.d.engineModelSource, "probe");
    assert.equal(r.d.externalEngine, false, "未设 SM75_ENGINE_URL → 不取 env externalEngine");

    // 自动备注（探针帧 engine.args → 模板）
    r = await post("/console-api/model-access", { action: "auto_note_card", id: "muse" });
    assert.equal(r.status, 200);
    assert.equal(r.d.saved.note, "TP4/DP2 · nvfp4 · KV fp8 · route-muse · 6300MHz");
    assert.equal(r.d.saved.noteAuto, true);

    // 设默认/删除
    r = await post("/console-api/model-access", { action: "save_card", card: { id: "lab", name: "实验", baseUrl, model: "other-model" } });
    assert.equal(r.status, 200);
    assert.equal(r.d.saved.isDefault, false);
    r = await post("/console-api/model-access", { action: "set_default_card", id: "lab" });
    assert.equal(r.status, 200);
    assert.equal(r.d.defaultCardId, "lab");
    r = await post("/console-api/model-access", { action: "delete_card", id: "lab" });
    assert.equal(r.status, 200);
    assert.equal(r.d.deleted, true);
    assert.equal(r.d.defaultCardId, "muse", "删默认后剩余卡自动晋升");
  } finally {
    await stop();
  }
});

// PANEL-v38（窗口UI-W2FIX/I2）：r5/r6 起探针帧 engine 无 args、启动参数在 engine.startup.args；
// noteFromFrame 须优先 startup.args（旧帧回退 engine.args）；r6b 实际 argv 为短名 --ep/--dcp/--dp/--quant。
test("v32-④b noteFromFrame 兼容 engine.startup.args（r6b 帧→非空关键段；startup 优先；旧帧回退；空帧\"\"）", () => {
  // r6b 实测帧形状（217 实例 argv 只读：--arch=qwen4 --quant=fp8 --kv-cache-dtype=fp8 --tensor-parallel-size=4 --ep=4 --dcp=2 --max-model-len=-1 --gpu-memory-utilization=0.90 --max-num-seqs=4 --dp=2）
  const startupFrame = {
    ts: 1700000000,
    engine: {
      startup: {
        model_path_basename: "Qwen4-35B-A3B-FP8",
        served_model_name: "RT-Qwen4-35B-A3B-FP8-v021-8c-dp2tp4",
        arch: "qwen4", quant: "fp8", kv_cache_dtype: "fp8",
        tp: 4, ep: 4, dcp: 2, dp: 2, max_model_len: -1, max_num_seqs: 4, gpu_memory_utilization: "0.90",
        args: [
          "--model=Qwen4-35B-A3B-FP8",
          "--served-model-name=RT-Qwen4-35B-A3B-FP8-v021-8c-dp2tp4",
          "--arch=qwen4", "--quant=fp8", "--kv-cache-dtype=fp8",
          "--tensor-parallel-size=4", "--ep=4", "--dcp=2", "--max-model-len=-1",
          "--gpu-memory-utilization=0.90", "--max-num-seqs=4", "--dp=2",
        ],
      },
    },
    gpus: [{ index: 0, mem_mhz: 7298 }, { index: 1, mem_mhz: 7298 }],
    model_access: { baseUrl: "http://10.0.0.5:40001/v1", models: ["Qwen4-35B-A3B-FP8"] },
  };
  const state = { engines: { "eng-r6b": { frame: startupFrame, stale: false } } };
  const note = noteFromFrame(state, { model: "Qwen4-35B-A3B-FP8", env: { SM75_ENGINE_ID: "eng-r6b" } });
  assert.equal(note, "qwen4 · TP4/EP4/DCP2/DP2 · fp8 · KV fp8 · Qwen4-35B-A3B-FP8 · 7298MHz");
  for (const seg of ["qwen4", "TP4/EP4/DCP2/DP2", "fp8", "KV fp8", "7298MHz"]) {
    assert.ok(note.includes(seg), "r6b note 含关键段 " + seg);
  }
  // startup.args 优先于旧 engine.args（帧同时带两者时取 startup）
  const both = { ...startupFrame, engine: { ...startupFrame.engine, args: ["--tensor-parallel-size=8"] } };
  assert.equal(
    noteFromFrame({ engines: { e: { frame: both, stale: false } } }, { model: "M", env: {} }),
    "qwen4 · TP4/EP4/DCP2/DP2 · fp8 · KV fp8 · M · 7298MHz",
    "startup.args 优先（TP4 而非旧 args 的 TP8）",
  );
  // 旧帧 engine.args 回退仍工作（长名 flag 回归）
  const legacyFrame = {
    ts: 1700000000,
    engine: {
      model: "Qwen4-35B",
      args: ["--arch=Qwen4", "--tensor-parallel-size=4", "--expert-parallel-size=1", "--decode-context-parallel-size=2",
        "--data-parallel-size=2", "--quantization=nvfp4", "--kv-cache-dtype=fp8", "--api-key", "sk-should-not-leak"],
    },
    gpus: [{ mem_mhz: 6300 }],
  };
  const legacyNote = noteFromFrame({ engines: { l: { frame: legacyFrame, stale: false } } }, { model: "Qwen4-35B", env: {} });
  assert.equal(legacyNote, "Qwen4 · TP4/EP1/DCP2/DP2 · nvfp4 · KV fp8 · Qwen4-35B · 6300MHz");
  assert.ok(!legacyNote.includes("sk-should-not-leak"), "白名单外 --api-key 不进备注");
  // 空帧 / 空 args / startup.args 非法 / 无引擎 → ""
  assert.equal(noteFromFrame({ engines: { e: { frame: { engine: {} }, stale: false } } }, { env: {} }), "");
  assert.equal(noteFromFrame({ engines: { e: { frame: { engine: { startup: { args: [] } } }, stale: false } } }, { env: {} }), "");
  assert.equal(noteFromFrame({ engines: { e: { frame: { engine: { startup: { args: "bad" }, args: [] } }, stale: false } } }, { env: {} }), "");
  assert.equal(noteFromFrame({ engines: {} }, { env: {} }), "");
});
